package upgrade

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strings"
	"sync"
	"testing"
	"testing/fstest"

	"github.com/alexwaumann/code-foundry/internal/db"
	"github.com/alexwaumann/code-foundry/internal/fsx"
	"github.com/alexwaumann/code-foundry/internal/paths"
	"github.com/alexwaumann/code-foundry/internal/store/artifact"
	"github.com/alexwaumann/code-foundry/internal/store/page"
)

// The homes these tests move are made as the version named made them: its database's migrations
// and no later ones, its rows and its files. The start then migrates the database, as an update
// does, and runs the step.
const (
	v029      = 72 // the last migration of v0.29.0, the last stable release
	mainSoFar = 78 // of main before the move: artifact records and versions
)

// Threads of the fixtures. Thread C is the folder of a thread that was removed.
const (
	threadA = "s-aaaaaaaaaaaa"
	threadB = "s-bbbbbbbbbbbb"
	threadC = "s-cccccccccccc"
)

// pagesHome is a home whose database the test still writes, before the first start.
type pagesHome struct {
	*testHome
	db *sql.DB
	// user is a folder outside the home: the user's own files, such as a checkout.
	user string
}

// homeAt is a home whose database has the migrations up to upTo, with threads A and B.
func homeAt(t *testing.T, upTo int) *pagesHome {
	t.Helper()
	all, err := db.LoadMigrations(db.Migrations())
	if err != nil {
		t.Fatal(err)
	}
	fsys := fstest.MapFS{}
	for _, m := range all {
		if m.Version <= upTo {
			fsys[m.Name] = &fstest.MapFile{Data: []byte(m.SQL)}
		}
	}
	h := &pagesHome{testHome: newTestHome(t), user: t.TempDir()}
	if h.db, err = db.OpenWith(t.Context(), h.DB(), fsys); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if h.db != nil {
			_ = h.db.Close()
		}
	})
	for _, id := range []string{threadA, threadB} {
		h.exec(`INSERT INTO threads (id, worktree_path, created_at, state) VALUES (?, ?, 1, 4)`, id, h.user)
	}
	return h
}

func (h *pagesHome) exec(q string, args ...any) {
	h.t.Helper()
	if _, err := h.db.Exec(q, args...); err != nil {
		h.t.Fatalf("%s: %v", q, err)
	}
}

// begin closes the fixture's database and starts the daemon of the update on the home.
func (h *pagesHome) begin() error {
	h.t.Helper()
	if h.db != nil {
		if err := h.db.Close(); err != nil {
			h.t.Fatal(err)
		}
		h.db = nil
	}
	return h.start(step100(h.t, "artifacts-folder"))
}

// key is how a store names the file at path: links resolved, as the volume spells it.
func key(t *testing.T, path string) string {
	t.Helper()
	real, err := filepath.EvalSymlinks(path)
	if err != nil {
		t.Fatal(err)
	}
	return fsx.OnDiskPath(real)
}

// home is the home with its links resolved, as keys spell it.
func (h *pagesHome) home() string { return key(h.t, h.Home()) }

// newKey is the key of the file at rel in the artifacts folder after the move.
func (h *pagesHome) newKey(rel string) string { return filepath.Join(h.home(), "artifacts", rel) }

// page writes a page at rel in the pages folder and returns its key.
func (h *pagesHome) page(rel string) string {
	h.t.Helper()
	h.write(filepath.Join("pages", rel), "<title>"+rel+"</title>")
	return key(h.t, filepath.Join(h.Home(), "pages", rel))
}

// userPage writes a page in the user's own folder and returns its key.
func (h *pagesHome) userPage(rel string) string {
	h.t.Helper()
	p := filepath.Join(h.user, rel)
	if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
		h.t.Fatal(err)
	}
	if err := os.WriteFile(p, []byte("<title>mine</title>"), 0o600); err != nil {
		h.t.Fatal(err)
	}
	return key(h.t, p)
}

// stored is what the page store keeps for the page with key k, as files of its storage folder.
type stored struct {
	storage string // storage.json
	trust   string // artifact.json, "" for none
	markers []string
}

func (h *pagesHome) storageDir(k string) string {
	return filepath.Join(h.Home(), "page-file-storage", storageName(k))
}

// keep writes the storage folder of the page with key k, as a page store did.
func (h *pagesHome) keep(k string, s stored) string {
	h.t.Helper()
	dir := h.storageDir(k)
	files := map[string]string{"path": k, "storage.json": s.storage}
	if s.trust != "" {
		files["artifact.json"] = s.trust
	}
	for _, m := range s.markers {
		files["credential-"+m] = ""
	}
	for name, text := range files {
		if err := os.MkdirAll(dir, 0o700); err != nil {
			h.t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, name), []byte(text), 0o600); err != nil {
			h.t.Fatal(err)
		}
	}
	return filepath.Base(dir)
}

// files are the files below dir and what they hold, by their path below it; a link as "-> target".
func files(t *testing.T, dir string) map[string]string {
	t.Helper()
	out := map[string]string{}
	err := filepath.WalkDir(dir, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, _ := filepath.Rel(dir, p)
		switch {
		case d.Type()&fs.ModeSymlink != 0:
			target, err := os.Readlink(p)
			if err != nil {
				return err
			}
			out[rel] = "-> " + target
		case d.Type().IsRegular():
			b, err := os.ReadFile(p)
			if err != nil {
				return err
			}
			out[rel] = string(b)
		}
		return err
	})
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		t.Fatal(err)
	}
	return out
}

// rows is a query's rows, each as its columns joined by "|", sorted.
func rows(t *testing.T, conn *sql.DB, q string) []string {
	t.Helper()
	r, err := conn.Query(q)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = r.Close() }()
	cols, _ := r.Columns()
	var out []string
	for r.Next() {
		vals := make([]any, len(cols))
		ptrs := make([]any, len(cols))
		for i := range vals {
			ptrs[i] = &vals[i]
		}
		if err := r.Scan(ptrs...); err != nil {
			t.Fatal(err)
		}
		parts := make([]string, len(vals))
		for i, v := range vals {
			parts[i] = fmt.Sprint(v)
			if b, ok := v.([]byte); ok {
				parts[i] = string(b)
			}
		}
		out = append(out, strings.Join(parts, "|"))
	}
	sort.Strings(out)
	return out
}

// open is the home's database as it is now.
func (h *pagesHome) open() *sql.DB {
	h.t.Helper()
	conn, err := db.Open(h.t.Context(), h.DB())
	if err != nil {
		h.t.Fatal(err)
	}
	h.t.Cleanup(func() { _ = conn.Close() })
	return conn
}

// trust is the artifact.json of the page with key k, as fields.
func (h *pagesHome) trust(k string) map[string]any {
	h.t.Helper()
	b, err := os.ReadFile(filepath.Join(h.storageDir(k), "artifact.json"))
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		h.t.Fatal(err)
	}
	var m map[string]any
	if err := json.Unmarshal(b, &m); err != nil {
		h.t.Fatal(err)
	}
	return m
}

// checkLink checks that pages is a link to artifacts, which is a folder.
func (h *pagesHome) checkLink() {
	h.t.Helper()
	if target, err := os.Readlink(filepath.Join(h.Home(), "pages")); err != nil || target != "artifacts" {
		h.t.Errorf("pages: %q, %v; want a link to artifacts", target, err)
	}
	if fi, err := os.Lstat(filepath.Join(h.Home(), "artifacts")); err != nil || !fi.IsDir() {
		h.t.Errorf("artifacts is no folder: %v", err)
	}
}

// v029Pages is a home as v0.29.0 left it: inline pages and pages a thread opened, in the pages
// folder, in a folder a person made there and in the user's checkout; one the user allowed, one
// refused, one an agent wrote; what pages stored, also for a page that is gone. v0.29.0 kept no
// trust records and no keys.
func v029Pages(t *testing.T) (h *pagesHome, keys map[string]string) { return pagesAt(t, v029) }

// pagesAt is v029Pages on a database with the migrations up to upTo.
func pagesAt(t *testing.T, upTo int) (h *pagesHome, keys map[string]string) {
	h = homeAt(t, upTo)
	keys = map[string]string{
		"welcome":   h.page("welcome.html"),
		"board":     h.page(threadA + "/board.html"),
		"refused":   h.page(threadB + "/refused.html"),
		"mine":      h.page("notes/mine.html"),
		"curve":     h.page("s-curve/plot.html"),
		"orphan":    h.page(threadC + "/left.html"),
		"checkout":  h.userPage("proj/report.html"),
		"downloads": h.userPage("dl/found.html"),
	}
	h.write("pages/"+threadA+"/chart.png", "png")
	keys["gone"] = filepath.Join(filepath.Dir(keys["board"]), "gone.html")
	for _, name := range []string{"board", "refused", "mine", "checkout", "gone"} {
		h.keep(keys[name], stored{storage: `{"n":"` + name + `"}`})
	}
	for _, q := range []struct {
		path, thread, how string
	}{
		{keys["board"], threadA, "shown"},
		{keys["board"], threadB, "shown"},
		{keys["refused"], threadB, "shown"},
		{keys["checkout"], threadA, "written"},
		{keys["downloads"], threadB, "shown"},
		{keys["gone"], threadA, "written"},
	} {
		h.exec(`INSERT INTO page_owners (path, thread_id, how, first_at, updated_at) VALUES (?, ?, ?, 10, 20)`, q.path, q.thread, q.how)
	}
	h.exec(`INSERT INTO page_consent (path, allowed, updated_at) VALUES (?, 0, 30), (?, 1, 30)`, keys["refused"], keys["mine"])
	for i, p := range []struct{ thread, path, base string }{
		{threadA, keys["board"], h.user},
		{threadB, "proj/report.html", h.user},
	} {
		data, _ := json.Marshal(map[string]any{"html": map[string]string{"path": p.path, "title": "Board", "base_dir": p.base}})
		h.exec(`INSERT INTO thread_items (thread_id, ordinal, item_id, kind, parent_tool_use_id, created_at, updated_at, data) VALUES (?, ?, ?, 'html', '', 5, 5, ?)`,
			p.thread, i, fmt.Sprintf("html-%d", i), string(data))
	}
	return h, keys
}

// A home from v0.29.0: the folder moves whole, what hangs on its pages' paths moves with them, the
// rest stays, and the older answers are in the records.
func TestMovesAHomeFromV029(t *testing.T) {
	h, keys := v029Pages(t)
	before := files(t, filepath.Join(h.Home(), "pages"))
	items := rows(t, h.db, `SELECT item_id, data FROM thread_items`)
	if err := h.begin(); err != nil {
		t.Fatal(err)
	}
	h.checkLink()
	if got := files(t, filepath.Join(h.Home(), "artifacts")); !mapsEqual(got, before) {
		t.Errorf("the artifacts folder holds %v, want what pages held: %v", got, before)
	}
	conn := h.open()
	moved := func(name string) string {
		return h.newKey(strings.TrimPrefix(keys[name], filepath.Join(h.home(), "pages")+"/"))
	}
	// What the pages stored, under their new paths; the checkout's as it was.
	for _, name := range []string{"board", "refused", "mine", "gone", "checkout"} {
		k := keys[name]
		if name != "checkout" {
			k = moved(name)
		}
		got := files(t, h.storageDir(k))
		if got["path"] != k || got["storage.json"] != `{"n":"`+name+`"}` {
			t.Errorf("%s's storage: %v", name, got)
		}
	}
	if left := files(t, filepath.Join(h.Home(), "page-file-storage")); len(left) != 5*2+3+1 {
		// five folders with a path and storage, three trust records, and the file that says so
		t.Errorf("page-file-storage holds %d files: %v", len(left), left)
	}
	wantOwners := []string{
		moved("board") + "|" + threadA + "|shown|10|20",
		moved("board") + "|" + threadB + "|shown|10|20",
		moved("gone") + "|" + threadA + "|written|10|20",
		moved("refused") + "|" + threadB + "|shown|10|20",
		keys["checkout"] + "|" + threadA + "|written|10|20",
		keys["downloads"] + "|" + threadB + "|shown|10|20",
	}
	sort.Strings(wantOwners)
	if got := rows(t, conn, `SELECT path, thread_id, how, first_at, updated_at FROM page_owners`); !slices.Equal(got, wantOwners) {
		t.Errorf("page_owners:\n%s\nwant\n%s", strings.Join(got, "\n"), strings.Join(wantOwners, "\n"))
	}
	// The answers are in the records now, and kept with the new paths.
	if got := rows(t, conn, `SELECT path, allowed FROM page_consent`); !slices.Equal(got, []string{moved("mine") + "|1", moved("refused") + "|0"}) {
		t.Errorf("page_consent: %v", got)
	}
	for name, want := range map[string]map[string]any{
		"refused":  {"id": digest("page:" + keys["refused"]), "suspended": true, "settled": true, "revision": digest("revision:" + digest("page:"+keys["refused"]))},
		"mine":     {"id": digest("page:" + keys["mine"]), "manual": true, "settled": true, "revision": digest("revision:" + digest("page:"+keys["mine"]))},
		"checkout": {"id": digest("page:" + keys["checkout"]), "settled": true, "revision": digest("revision:" + digest("page:"+keys["checkout"]))},
		"board":    nil, // trusted by its folder, as it was
	} {
		k := keys[name]
		if name != "checkout" {
			k = moved(name)
		}
		if got := h.trust(k); !mapsEqual(got, want) {
			t.Errorf("%s's record: %v, want %v", name, got, want)
		}
	}
	// A gone page in a thread's folder is trusted by its place when it comes back, as it was.
	if got := h.trust(moved("gone")); got != nil {
		t.Errorf("gone's record: %v", got)
	}
	// Conversations keep their paths: the link leads there.
	if got := rows(t, conn, `SELECT item_id, data FROM thread_items`); !slices.Equal(got, items) {
		t.Errorf("thread items changed: %v", got)
	}
	if h.read("upgrades/done") != "1.0.0/artifacts-folder\n" {
		t.Errorf("record %q", h.read("upgrades/done"))
	}
	if backups := h.copies(); !slices.Contains(backups, "db.sqlite") || !slices.ContainsFunc(backups, func(c string) bool { return strings.HasPrefix(c, "page-file-storage/") }) {
		t.Errorf("copies kept: %v", backups)
	}
	// The database's copy is the user's alone, as the database is.
	copies, _ := filepath.Glob(filepath.Join(h.Upgrades(), "backups", "*", "db.sqlite"))
	for _, c := range copies {
		fi, err := os.Stat(c)
		if err != nil {
			t.Fatal(err)
		}
		if m := fi.Mode().Perm(); m != 0o600 {
			t.Errorf("%s is %v, want -rw-------", c, m)
		}
	}
	if len(copies) == 0 {
		t.Error("no copy of the database")
	}
}

// mapsEqual compares two maps whose values are strings or JSON values.
func mapsEqual[V any](a, b map[string]V) bool {
	if len(a) != len(b) {
		return false
	}
	for k, v := range a {
		w, ok := b[k]
		if !ok || fmt.Sprint(v) != fmt.Sprint(w) {
			return false
		}
	}
	return true
}

// mainPages is a home from main before the move: artifact records with versions, trust records
// with keys, a version being written back, and a layout with tabs of pages.
func mainPages(t *testing.T) (h *pagesHome, keys map[string]string) {
	h, keys = pagesAt(t, mainSoFar)
	keys["doc"] = h.page(threadA + "/plan.md")
	for _, a := range []struct{ id, kind, path string }{
		{"a-111111111111", "page", keys["board"]},
		{"a-222222222222", "document", keys["doc"]},
		{"a-333333333333", "page", keys["checkout"]},
	} {
		h.exec(`INSERT INTO artifacts (id, kind, created_at, updated_at, saved, current_version, last_version) VALUES (?, ?, 1, 1, 1, 1, 1)`, a.id, a.kind)
		h.exec(`INSERT INTO artifact_files (artifact_id, position, path) VALUES (?, 0, ?)`, a.id, a.path)
		h.exec(`INSERT INTO artifact_links (artifact_id, thread_id, source, linked_at) VALUES (?, ?, 'attach', 1)`, a.id, threadA)
		h.exec(`INSERT INTO artifact_versions (artifact_id, number, created_at, size, files) VALUES (?, 1, 1, 9, ?)`, a.id, `[{"name":"`+filepath.Base(a.path)+`","size":9,"mode":420,"sha256":"x"}]`)
		h.write(filepath.Join("artifact-versions", a.id, "1", "0", filepath.Base(a.path)), "version 1")
	}
	temps, _ := json.Marshal([]string{filepath.Join(filepath.Dir(keys["doc"]), ".cf-version-0123456789abcdef"), filepath.Join(h.user, "x")})
	h.exec(`INSERT INTO artifact_swaps (artifact_id, number, temps, started_at) VALUES ('a-222222222222', 1, ?, 1)`, string(temps))
	// The board keeps two keys, one replaced and not yet deleted.
	h.keep(keys["board"], stored{
		storage: `{"n":"board"}`,
		trust:   `{"id":"BOARD","settled":true,"ordinary":true,"credentials":{"api":"` + strings.Repeat("a", 64) + `"},"future":{"kept":1}}`,
		markers: []string{strings.Repeat("a", 64), strings.Repeat("b", 64)},
	})
	// A tab of the board under the home as given, one of the checkout, and a terminal in a thread's folder.
	board := filepath.Join(h.Home(), "pages", threadA, "board.html")
	doc := fmt.Sprintf(`{"v":2,"rev":12345678901234,"root":{"t":"pane","id":"p-1","tabs":[{"kind":"file","key":%q,"params":{"path":%q,"title":"<b> & co"}},{"kind":"file","key":%q,"params":{"path":%q}},{"kind":"terminal","params":{"cwd":%q}}]}}`,
		"file:"+board, board, "file:"+keys["checkout"], keys["checkout"], filepath.Join(h.home(), "pages", threadA))
	h.exec(`INSERT INTO layout_spaces (id, name, position, doc, updated_at) VALUES ('sp-a', 'Main', 0, ?, 1), ('sp-b', 'Two', 1, '{"v":2}', 1)`, doc)
	return h, keys
}

func TestMovesAHomeFromMain(t *testing.T) {
	h, keys := mainPages(t)
	versions := files(t, filepath.Join(h.Home(), "artifact-versions"))
	boardDir := filepath.Base(h.storageDir(keys["board"]))
	if err := h.begin(); err != nil {
		t.Fatal(err)
	}
	h.checkLink()
	conn := h.open()
	board, doc := h.newKey(threadA+"/board.html"), h.newKey(threadA+"/plan.md")
	if got := rows(t, conn, `SELECT artifact_id, path FROM artifact_files`); !slices.Equal(got, []string{
		"a-111111111111|" + board, "a-222222222222|" + doc, "a-333333333333|" + keys["checkout"],
	}) {
		t.Errorf("artifact_files: %v", got)
	}
	if got := files(t, filepath.Join(h.Home(), "artifact-versions")); !mapsEqual(got, versions) {
		t.Errorf("versions changed: %v", got)
	}
	var temps string
	if err := conn.QueryRow(`SELECT temps FROM artifact_swaps`).Scan(&temps); err != nil {
		t.Fatal(err)
	}
	if want, _ := json.Marshal([]string{filepath.Join(filepath.Dir(doc), ".cf-version-0123456789abcdef"), filepath.Join(h.user, "x")}); temps != string(want) {
		t.Errorf("swap journal: %s", temps)
	}
	// The board's keys are named after the folder they were saved for, which keeps their name.
	got := files(t, h.storageDir(board))
	if got["keychain"] != boardDir || got["path"] != board || len(got) != 6 ||
		!strings.Contains(got["artifact.json"], `"future":{"kept":1}`) || !strings.Contains(got["artifact.json"], `"BOARD"`) {
		t.Errorf("the board's storage: %v", got)
	}
	var layout string
	if err := conn.QueryRow(`SELECT doc FROM layout_spaces WHERE id = 'sp-a'`).Scan(&layout); err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{
		`"path":"` + filepath.Join(h.Home(), "artifacts", threadA, "board.html") + `"`,
		`"key":"file:` + filepath.Join(h.Home(), "artifacts", threadA, "board.html") + `"`,
		`"path":"` + keys["checkout"] + `"`, `"key":"file:` + keys["checkout"] + `"`,
		`"cwd":"` + filepath.Join(h.home(), "artifacts", threadA) + `"`,
		`"rev":12345678901234`, `"title":"<b> & co"`,
	} {
		if !strings.Contains(layout, want) {
			t.Errorf("the layout does not say %s:\n%s", want, layout)
		}
	}
	if got := rows(t, conn, `SELECT doc FROM layout_spaces WHERE id = 'sp-b'`); !slices.Equal(got, []string{`{"v":2}`}) {
		t.Errorf("another space changed: %v", got)
	}
}

// After the move the stores of 1.0.0 find everything by the new path and by the old one, which
// leads there: trust, what pages stored, their keys and the records of artifacts. The page
// store's sweep deletes a key that was replaced under the name it was saved with, and no other.
func TestStoresReadTheMovedHome(t *testing.T) {
	h, keys := mainPages(t)
	boardDir := filepath.Base(h.storageDir(keys["board"]))
	if err := h.begin(); err != nil {
		t.Fatal(err)
	}
	conn := h.open()
	keychain := &recordingKeychain{}
	pages, err := page.New(t.Context(), page.Options{
		DB: conn, Home: h.user, PagesRoot: filepath.Join(h.Home(), "artifacts"), StorageRoot: filepath.Join(h.Home(), "page-file-storage"),
		Credentials: keychain, ThreadExists: func(id string) bool { return id == threadA || id == threadB },
	})
	if err != nil {
		t.Fatal(err)
	}
	if want := []string{"delete " + boardDir + "/" + strings.Repeat("b", 64)}; !slices.Equal(keychain.calls, want) {
		t.Errorf("the sweep asked the Keychain %v, want %v", keychain.calls, want)
	}
	old := func(rel string) string { return filepath.Join(h.Home(), "pages", rel) }
	for _, tt := range []struct {
		path             string
		trusted, by      bool
		storage, id, own string
	}{
		{path: old(threadA + "/board.html"), trusted: true, storage: "board", id: "BOARD", own: threadA},
		{path: h.newKey(threadA + "/board.html"), trusted: true, storage: "board", id: "BOARD", own: threadA},
		{path: old(threadB + "/refused.html")},
		{path: old("notes/mine.html"), trusted: true, by: true, storage: "mine"},
		{path: old("s-curve/plot.html")},
		{path: keys["checkout"], trusted: true, storage: "checkout", own: threadA},
		{path: keys["downloads"], own: threadB},
	} {
		a, err := pages.Access(t.Context(), tt.path)
		if err != nil || a.Trusted != tt.trusted || a.TrustedByUser != tt.by || (tt.id != "" && a.ArtifactID != tt.id) || (tt.own != "" && a.Owner != tt.own) {
			t.Errorf("%s: %+v, %v", tt.path, a, err)
			continue
		}
		if !tt.trusted {
			continue
		}
		got, err := pages.Storage(t.Context(), tt.path)
		if err != nil || got["n"] != `"`+tt.storage+`"` {
			t.Errorf("%s's storage: %v, %v", tt.path, got, err)
		}
	}
	if a, err := pages.Access(t.Context(), old(threadA+"/board.html")); err != nil || len(a.Credentials) != 1 {
		t.Errorf("the board's keys: %+v, %v", a.Credentials, err)
	}
	artifacts, err := artifact.New(t.Context(), artifact.Options{DB: conn, Root: filepath.Join(h.Home(), "artifacts"), Versions: filepath.Join(h.Home(), "artifact-versions")})
	if err != nil {
		t.Fatal(err)
	}
	if found := artifacts.Find(old(threadA + "/plan.md")); len(found) != 1 || found[0].ID != "a-222222222222" {
		t.Errorf("by the old path: %v", found)
	}
	if _, err := os.Lstat(filepath.Join(h.Home(), "pages", threadA)); err != nil {
		t.Errorf("a thread's folder by the old path: %v", err)
	}
}

// recordingKeychain notes what the page store asks of the Keychain, and has no items.
type recordingKeychain struct {
	mu    sync.Mutex
	calls []string
}

func (k *recordingKeychain) note(s string) {
	k.mu.Lock()
	defer k.mu.Unlock()
	k.calls = append(k.calls, s)
}

func (k *recordingKeychain) Get(_ context.Context, owner, ref string) (string, bool, error) {
	k.note("get " + owner + "/" + ref)
	return "", false, nil
}

func (k *recordingKeychain) Set(_ context.Context, owner, ref, _ string) error {
	k.note("set " + owner + "/" + ref)
	return nil
}

func (k *recordingKeychain) Delete(_ context.Context, owner, ref string) error {
	k.note("delete " + owner + "/" + ref)
	return nil
}

// state is everything of the home that the step may change, to compare two homes.
func (h *pagesHome) state() map[string]string {
	h.t.Helper()
	out := map[string]string{}
	for _, dir := range []string{"pages", "artifacts", "artifacts.before-1.0.0", "page-file-storage", "artifact-versions", linkName} {
		for rel, text := range files(h.t, filepath.Join(h.Home(), dir)) {
			out[dir+"/"+rel] = text
		}
		if target, err := os.Readlink(filepath.Join(h.Home(), dir)); err == nil {
			out[dir] = "-> " + target
		}
	}
	conn, err := db.Open(h.t.Context(), h.DB())
	if err != nil {
		h.t.Fatal(err)
	}
	defer func() { _ = conn.Close() }()
	if b, err := os.ReadFile(filepath.Join(h.Home(), "artifacts.before-1.0.0")); err == nil {
		out["artifacts.before-1.0.0"] = string(b)
	}
	for _, q := range []string{
		`SELECT * FROM page_owners`, `SELECT * FROM page_consent`, `SELECT artifact_id, position, path FROM artifact_files`,
		`SELECT artifact_id, temps FROM artifact_swaps`, `SELECT id, doc FROM layout_spaces`, `SELECT thread_id, doc FROM layout_threads`,
	} {
		out[q] = strings.Join(rows(h.t, conn, q), "\n")
	}
	return out
}

func diff(a, b map[string]string) []string {
	var out []string
	for k, v := range a {
		if b[k] != v {
			out = append(out, fmt.Sprintf("%s: %q, then %q", k, v, b[k]))
		}
	}
	for k, v := range b {
		if _, ok := a[k]; !ok {
			out = append(out, fmt.Sprintf("%s: none, then %q", k, v))
		}
	}
	sort.Strings(out)
	return out
}

// Run again, the step changes nothing: on a moved home, and on one whose record of steps was lost.
func TestMoveTwice(t *testing.T) {
	h, _ := mainPages(t)
	if err := h.begin(); err != nil {
		t.Fatal(err)
	}
	once := h.state()
	h.write("upgrades/done", "")
	if err := h.begin(); err != nil {
		t.Fatal(err)
	}
	if d := diff(once, h.state()); len(d) > 0 {
		t.Errorf("the second run changed:\n%s", strings.Join(d, "\n"))
	}
}

const envStop = "CF_TEST_ARTIFACTS_STOP"

// A daemon killed at any stage of the move, for real: a process of its own exits there without
// any cleanup. The next start finishes the move, to the same home as a move that was not stopped:
// of a home from main, and of one with a folder of the user's in the way.
func TestMoveKilledAtEachStage(t *testing.T) {
	if spec := os.Getenv(envStop); spec != "" {
		home, at, _ := strings.Cut(spec, "|")
		artifactsStop = func(stage string) error {
			if stage == at {
				os.Exit(7)
			}
			return nil
		}
		h := &testHome{t: t, Paths: paths.New(home)}
		_ = h.start(step100(t, "artifacts-folder"))
		return
	}
	for _, home := range []struct {
		name   string
		make   func(t *testing.T) *pagesHome
		stages []string
	}{
		{"from main", func(t *testing.T) *pagesHome { h, _ := mainPages(t); return h },
			[]string{"settled", "rekeyed one", "rekeyed", "copied", "renamed", "swapped", "committed"}},
		{"in the way", func(t *testing.T) *pagesHome { h, _ := userArtifacts(t); return h },
			[]string{"aside rekeyed one", "aside committed", "settled", "rekeyed one", "renamed", "committed"}},
	} {
		t.Run(home.name, func(t *testing.T) {
			want := func() map[string]string {
				h := home.make(t)
				if err := h.begin(); err != nil {
					t.Fatal(err)
				}
				return h.relative(h.state())
			}()
			for _, at := range home.stages {
				t.Run(at, func(t *testing.T) {
					h := home.make(t)
					if err := h.db.Close(); err != nil {
						t.Fatal(err)
					}
					h.db = nil
					cmd := exec.CommandContext(t.Context(), os.Args[0], "-test.run=^TestMoveKilledAtEachStage$")
					cmd.Env = append(os.Environ(), envStop+"="+h.Home()+"|"+at)
					out, err := cmd.CombinedOutput()
					if exit := (*exec.ExitError)(nil); !errors.As(err, &exit) || exit.ExitCode() != 7 {
						t.Fatalf("the killed daemon: %v\n%s", err, out)
					}
					if err := h.begin(); err != nil {
						t.Fatal(err)
					}
					if d := diff(want, h.relative(h.state())); len(d) > 0 {
						t.Errorf("after a kill at %q:\n%s", at, strings.Join(d, "\n"))
					}
				})
			}
		})
	}
}

// relative is a state with the home's paths and the storage folders' names, which differ between
// two homes, replaced by names that do not.
func (h *pagesHome) relative(s map[string]string) map[string]string {
	out := map[string]string{}
	repl := strings.NewReplacer(h.home(), "<home>", h.Home(), "<home>", h.user, "<user>", key(h.t, h.user), "<user>")
	names := map[string]string{}
	for k, v := range s {
		if strings.HasPrefix(k, "page-file-storage/") && strings.HasSuffix(k, "/path") {
			names[strings.Split(k, "/")[1]] = repl.Replace(v)
		}
	}
	for k, v := range s {
		if parts := strings.Split(k, "/"); len(parts) > 2 && parts[0] == "page-file-storage" {
			parts[1] = names[parts[1]]
			k = strings.Join(parts, "/")
			// Ids made from a path differ with the home's.
			v = derived.ReplaceAllString(v, `"$1":"<from the path>"`)
			if strings.HasSuffix(k, "/keychain") {
				v = names[v]
				if v == "" {
					v = "<a folder from before>"
				}
			}
		}
		out[repl.Replace(k)] = repl.Replace(v)
	}
	return out
}

var derived = regexp.MustCompile(`"(id|revision)":"[0-9a-f]{64}"`)

// A step that fails puts everything back as it was: the folder, the storage, the database. The
// start stops and says why; the next one moves the home.
func TestMoveFailsAndPutsBack(t *testing.T) {
	h, _ := mainPages(t)
	if err := h.db.Close(); err != nil {
		t.Fatal(err)
	}
	h.db = nil
	if err := h.start(); err != nil { // the migrations, as main ran them
		t.Fatal(err)
	}
	before := h.state()
	artifactsStop = func(stage string) error {
		if stage == "swapped" {
			return errors.New("the disk is full")
		}
		return nil
	}
	err := h.begin()
	artifactsStop = nil
	if err == nil || !strings.Contains(err.Error(), "the disk is full") || !strings.Contains(err.Error(), "artifacts folder") || errors.Is(err, errNotPutBack) {
		t.Fatalf("err %v; want one that says what failed and that everything is back", err)
	}
	if d := diff(before, h.state()); len(d) > 0 {
		t.Errorf("not put back:\n%s", strings.Join(d, "\n"))
	}
	if h.read("upgrades/done") != "" {
		t.Errorf("record %q", h.read("upgrades/done"))
	}
	if err := h.begin(); err != nil {
		t.Fatal(err)
	}
	h.checkLink()
}

// userArtifacts is a home from main with a folder artifacts that the user made: a page in it that
// the user allowed, with what it stored and a thread that showed it, an artifact of it and a tab,
// and a page in the pages folder of the same name that nobody trusted.
func userArtifacts(t *testing.T) (*pagesHome, map[string]string) {
	h, keys := mainPages(t)
	h.write("artifacts/notes/mine.html", "<title>the user's</title>")
	keys["user's"] = key(t, filepath.Join(h.Home(), "artifacts", "notes", "mine.html"))
	keys["same name"] = h.page("other/mine.html")
	h.write("artifacts/other/mine.html", "<title>the user's too</title>")
	keys["user's other"] = key(t, filepath.Join(h.Home(), "artifacts", "other", "mine.html"))
	h.keep(keys["user's other"], stored{storage: `{"n":"user's other"}`, trust: `{"id":"USER","settled":true}`, markers: []string{strings.Repeat("c", 64)}})
	h.exec(`INSERT INTO page_consent (path, allowed, updated_at) VALUES (?, 1, 40)`, keys["user's"])
	h.exec(`INSERT INTO page_owners (path, thread_id, how, first_at, updated_at) VALUES (?, ?, 'shown', 10, 20)`, keys["user's other"], threadB)
	h.exec(`INSERT INTO artifacts (id, kind, created_at, updated_at, saved, current_version, last_version) VALUES ('a-444444444444', 'page', 1, 1, 1, 0, 0)`)
	h.exec(`INSERT INTO artifact_files (artifact_id, position, path) VALUES ('a-444444444444', 0, ?)`, keys["user's other"])
	return h, keys
}

// What is in the way of the artifacts folder is kept, under a name that says why: never merged
// into, never overwritten, also when it is empty.
func TestArtifactsThereAlready(t *testing.T) {
	for _, tt := range []struct {
		name  string
		make  func(h *pagesHome)
		aside map[string]string
	}{
		{"a folder of the user's", func(h *pagesHome) { h.write("artifacts/mine.txt", "mine") }, map[string]string{"mine.txt": "mine"}},
		{"a file", func(h *pagesHome) { h.write("artifacts", "a file") }, map[string]string{".": "a file"}},
		{"a link the user made", func(h *pagesHome) {
			if err := os.Symlink(h.user, filepath.Join(h.Home(), "artifacts")); err != nil {
				t.Fatal(err)
			}
		}, map[string]string{".": "-> "}},
		{"an empty folder", func(h *pagesHome) {
			if err := os.Mkdir(filepath.Join(h.Home(), "artifacts"), 0o700); err != nil {
				t.Fatal(err)
			}
		}, map[string]string{}},
	} {
		t.Run(tt.name, func(t *testing.T) {
			h, _ := v029Pages(t)
			tt.make(h)
			h.write("artifacts.before-1.0.0", "taken")
			before := files(t, filepath.Join(h.Home(), "pages"))
			if err := h.begin(); err != nil {
				t.Fatal(err)
			}
			h.checkLink()
			if got := files(t, filepath.Join(h.Home(), "artifacts")); !mapsEqual(got, before) {
				t.Errorf("artifacts: %v", got)
			}
			aside := filepath.Join(h.Home(), "artifacts.before-1.0.0-2")
			got := files(t, aside)
			fi, err := os.Lstat(aside)
			switch {
			case err != nil:
				t.Fatalf("nothing put aside: %v", err)
			case fi.Mode()&fs.ModeSymlink != 0:
				got = map[string]string{".": "-> "}
			case fi.Mode().IsRegular():
				b, _ := os.ReadFile(aside)
				got = map[string]string{".": string(b)}
			}
			if !mapsEqual(got, tt.aside) || h.read("artifacts.before-1.0.0") != "taken" {
				t.Errorf("put aside: %v", got)
			}
		})
	}
}

// What names the files of a folder put aside follows them, and a page that moves to the same name
// gains nothing of theirs.
func TestArtifactsAsideKeepTheirRecords(t *testing.T) {
	h, keys := userArtifacts(t)
	if err := h.begin(); err != nil {
		t.Fatal(err)
	}
	h.checkLink()
	aside := func(name string) string {
		return filepath.Join(h.home(), "artifacts.before-1.0.0", strings.TrimPrefix(keys[name], filepath.Join(h.home(), "artifacts")+"/"))
	}
	sameName := h.newKey("other/mine.html")
	if got := h.trust(sameName); got != nil {
		t.Errorf("the page of the same name has a record: %v", got)
	}
	if got := files(t, h.storageDir(sameName)); len(got) != 0 {
		t.Errorf("the page of the same name has storage: %v", got)
	}
	if got := files(t, h.storageDir(aside("user's other"))); got["storage.json"] != `{"n":"user's other"}` || got["keychain"] != storageName(keys["user's other"]) {
		t.Errorf("the user's page's storage: %v", got)
	}
	if got := h.trust(aside("user's")); got["manual"] != true || got["settled"] != true {
		t.Errorf("the user's answer: %v", got)
	}
	conn := h.open()
	for q, want := range map[string]string{
		`SELECT path FROM page_owners WHERE thread_id = '` + threadB + `' AND path LIKE '%before%'`: aside("user's other"),
		`SELECT path FROM artifact_files WHERE artifact_id = 'a-444444444444'`:                      aside("user's other"),
		`SELECT path FROM page_consent WHERE allowed = 1 AND updated_at = 40`:                       aside("user's"),
	} {
		if got := rows(t, conn, q); !slices.Equal(got, []string{want}) {
			t.Errorf("%s: %v, want %s", q, got, want)
		}
	}
}

// A pages folder that is a link to another place, such as another volume: the link moves, and the
// files and every key stay where they are.
func TestPagesIsALink(t *testing.T) {
	h := homeAt(t, v029)
	elsewhere := filepath.Join(h.user, "my pages")
	if err := os.MkdirAll(filepath.Join(elsewhere, threadA), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(elsewhere, threadA, "board.html"), []byte("board"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(elsewhere, filepath.Join(h.Home(), "pages")); err != nil {
		t.Fatal(err)
	}
	board := key(t, filepath.Join(h.Home(), "pages", threadA, "board.html"))
	h.keep(board, stored{storage: `{"n":1}`})
	h.exec(`INSERT INTO page_owners (path, thread_id, how, first_at, updated_at) VALUES (?, ?, 'shown', 1, 1)`, board, threadA)
	if err := h.begin(); err != nil {
		t.Fatal(err)
	}
	if target, err := os.Readlink(filepath.Join(h.Home(), "artifacts")); err != nil || target != elsewhere {
		t.Errorf("artifacts: %q, %v; want the user's link", target, err)
	}
	h.checkLinkTo("artifacts")
	if got := files(t, h.storageDir(board)); got["path"] != board || got["keychain"] != "" {
		t.Errorf("the storage moved: %v", got)
	}
	if got := rows(t, h.open(), `SELECT path FROM page_owners`); !slices.Equal(got, []string{board}) {
		t.Errorf("page_owners: %v", got)
	}
	if b, err := os.ReadFile(filepath.Join(h.Home(), "pages", threadA, "board.html")); err != nil || string(b) != "board" {
		t.Errorf("by the old path: %q, %v", b, err)
	}
}

func (h *pagesHome) checkLinkTo(target string) {
	h.t.Helper()
	if got, err := os.Readlink(filepath.Join(h.Home(), "pages")); err != nil || got != target {
		h.t.Errorf("pages: %q, %v; want a link to %s", got, err, target)
	}
}

// A home without pages: the link is there for threads that are told of it, and nothing else.
func TestNoPagesFolder(t *testing.T) {
	h := homeAt(t, v029)
	if err := h.begin(); err != nil {
		t.Fatal(err)
	}
	h.checkLink()
	if got := files(t, filepath.Join(h.Home(), "artifacts")); len(got) != 0 {
		t.Errorf("artifacts: %v", got)
	}
}

// The trust that the page store of before 1.0.0 worked out from older answers, case by case, is
// what the page store of 1.0.0 reads from the records after the step.
func TestSettlesOlderTrust(t *testing.T) {
	for _, tt := range []struct {
		name            string
		keep            func(h *pagesHome, path string)
		trusted, byUser bool
	}{
		{"nothing", func(*pagesHome, string) {}, false, false},
		{"allowed", func(h *pagesHome, p string) { h.answer(p, true, 5) }, true, true},
		{"refused", func(h *pagesHome, p string) { h.answer(p, false, 5) }, false, false},
		{"an agent wrote it", func(h *pagesHome, p string) { h.claimed(p, threadA, "written") }, true, false},
		{"a thread showed it", func(h *pagesHome, p string) { h.claimed(p, threadA, "shown") }, false, false},
		{"one thread showed it, another wrote it", func(h *pagesHome, p string) {
			h.claimed(p, threadA, "shown")
			h.claimed(p, threadB, "written")
		}, true, false},
		{"shown and allowed", func(h *pagesHome, p string) { h.claimed(p, threadA, "shown"); h.answer(p, true, 5) }, true, true},
		{"an agent wrote it, refused", func(h *pagesHome, p string) { h.claimed(p, threadA, "written"); h.answer(p, false, 5) }, false, false},
		{"a removed thread wrote it", func(h *pagesHome, p string) {
			h.claimed(p, threadA, "written")
			h.exec(`DELETE FROM threads WHERE id = ?`, threadA)
		}, false, false},
		{"created, with a record, refused", func(h *pagesHome, p string) {
			h.keep(p, stored{trust: `{"id":"OLD","document_id":"D"}`})
			h.answer(p, false, 5)
		}, false, false},
		{"by hand, the bridge allowed", func(h *pagesHome, p string) {
			h.keep(p, stored{trust: `{"id":"OLD","manual":true,"bridge":1}`})
		}, true, true},
		{"by hand, the bridge refused", func(h *pagesHome, p string) {
			h.keep(p, stored{trust: `{"id":"OLD","manual":true,"bridge":2}`})
		}, false, false},
		{"refused, then allowed under another spelling", func(h *pagesHome, p string) {
			h.answer(p, false, 5)
			h.answer(strings.ToUpper(p), true, 6)
		}, true, true},
		// As the page store read it: of rows of one time, the one under the file's own spelling.
		{"allowed, and refused at the same time under another spelling", func(h *pagesHome, p string) {
			h.answer(p, true, 5)
			h.answer(strings.ToUpper(p), false, 5)
		}, true, true},
		{"refused, and allowed at the same time under another spelling", func(h *pagesHome, p string) {
			h.answer(p, false, 5)
			h.answer(strings.ToUpper(p), true, 5)
		}, false, false},
		{"settled, the answer older", func(h *pagesHome, p string) {
			h.keep(p, stored{trust: `{"id":"OLD","manual":true,"settled":true}`})
			h.answer(p, false, 5)
		}, true, true},
		// The row goes with its thread, and the file is not there to say what it is.
		{"an agent wrote it, and it is away", func(h *pagesHome, p string) {
			h.claimed(p, threadA, "written")
			if err := os.Rename(p, p+".away"); err != nil {
				t.Fatal(err)
			}
		}, false, false},
	} {
		t.Run(tt.name, func(t *testing.T) {
			h := homeAt(t, mainSoFar)
			path := h.userPage("old.html")
			tt.keep(h, path)
			if err := h.begin(); err != nil {
				t.Fatal(err)
			}
			if _, err := os.Stat(path + ".away"); err == nil {
				if err := os.Rename(path+".away", path); err != nil {
					t.Fatal(err)
				}
			}
			pages, err := page.New(t.Context(), page.Options{
				DB: h.open(), Home: h.user, PagesRoot: filepath.Join(h.Home(), "artifacts"), StorageRoot: filepath.Join(h.Home(), "page-file-storage"),
				ThreadExists: func(id string) bool { return id == threadA || id == threadB },
			})
			if err != nil {
				t.Fatal(err)
			}
			a, err := pages.Access(t.Context(), path)
			if err != nil || a.Trusted != tt.trusted || a.TrustedByUser != tt.byUser {
				t.Errorf("%+v, %v; want trusted %v, by the user %v", a, err, tt.trusted, tt.byUser)
			}
		})
	}
}

// answer keeps what the user said about the page at path, as v0.29.0 did.
func (h *pagesHome) answer(path string, yes bool, at int) {
	h.t.Helper()
	h.exec(`INSERT OR REPLACE INTO page_consent (path, allowed, updated_at) VALUES (?, ?, ?)`, path, yes, at)
}

// claimed is a page_owners row of v0.29.0.
func (h *pagesHome) claimed(path, thread, how string) {
	h.t.Helper()
	h.exec(`INSERT INTO page_owners (path, thread_id, how, first_at, updated_at) VALUES (?, ?, ?, 5, 5)`, path, thread, how)
}
