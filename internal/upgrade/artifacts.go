package upgrade

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"

	"golang.org/x/sys/unix"

	"github.com/alexwaumann/code-foundry/internal/fsx"
	"github.com/alexwaumann/code-foundry/internal/pagestorage"
)

// artifactsFolder is the step that renames <home>/pages to <home>/artifacts, the folder of 1.0.0's
// artifacts, and leaves a link with the old name, so that what threads, pages and conversations
// name by the old path still opens the same file.
//
// What hangs on a page's path goes along: its storage folder in page-file-storage, which is named
// after the path (trust, cf.storage, the markers of its keys), the tables page_owners,
// page_consent, artifact_files and artifact_swaps, and the paths in the layout's tabs. They hold
// the new path with links resolved, since the stores open files with no link on the way. A
// Keychain item is named after the storage folder that it was saved for: a folder that moves
// keeps that name in its file keychain, and the item is never touched.
//
// What older versions kept apart from a page's trust record (the user's answers in page_consent,
// and an agent's write in page_owners) is written into its record first, as the page store read
// it until now, so that nothing reads them after this step.
//
// The order makes every stop safe:
//
//  1. What is in the way of the new name goes aside, with what names files in it (putAside).
//  2. The trust records are written, and a file in page-file-storage says that they are.
//  3. The storage folders are renamed, each looking whether it is done already.
//  4. The database is copied, the folder renamed and linked, and the tables change in one
//     transaction, last. A failure before that puts the folder back, and Backup the storage.
func artifactsFolder(ctx context.Context, h *Home) error {
	f, err := newFolders(h.Paths.Home())
	if err != nil {
		return err
	}
	storage := filepath.Join(f.home, pageStorageName)
	if err := putAside(ctx, h, f, storage); err != nil {
		return err
	}
	if err := h.Backup(ctx, storage); err != nil {
		return err
	}
	if err := settleTrust(ctx, h, f, storage); err != nil {
		return fmt.Errorf("write down the trust that older versions kept: %w", err)
	}
	if err := stopAt("settled"); err != nil {
		return err
	}
	d, err := f.look()
	if err != nil {
		return err
	}
	m := f.mapping(pagesName, artifactsName)
	if err := rekeyStorage(h, storage, m, "rekeyed one"); err != nil {
		return fmt.Errorf("move what pages stored: %w", err)
	}
	if err := stopAt("rekeyed"); err != nil {
		return err
	}
	if err := h.BackupDB(ctx); err != nil {
		return err
	}
	if err := stopAt("copied"); err != nil {
		return err
	}
	tx, err := h.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	if err := rewriteTables(ctx, tx, m); err != nil {
		return fmt.Errorf("give the database the new paths: %w", err)
	}
	undo, err := f.swap(d)
	if err != nil {
		return err
	}
	if err := stopAt("swapped"); err != nil {
		err = fmt.Errorf("give the database the new paths: %w", err)
		if back := undo(); back != nil {
			return fmt.Errorf("%w: %w; %w", errNotPutBack, err, back)
		}
		return err
	}
	if err := tx.Commit(); err != nil {
		if back := undo(); back != nil {
			return fmt.Errorf("%w: %w; %w", errNotPutBack, err, back)
		}
		return fmt.Errorf("give the database the new paths: %w", err)
	}
	return stopAt("committed")
}

// artifactsStop, set by tests, is asked at each stage of the step whether to stop there: a
// process that exits, or an error.
var artifactsStop func(at string) error

func stopAt(at string) error {
	if artifactsStop == nil {
		return nil
	}
	return artifactsStop(at)
}

// The names the step reads and writes. They are written out here and not taken from the stores:
// the step runs on a home of any version before 1.0.0, and the stores follow today's shape.
const (
	pagesName       = "pages"
	artifactsName   = "artifacts"
	pageStorageName = "page-file-storage"
	// In a page's storage folder: the page's path, its trust record, and the owner of its
	// Keychain items when that is not the folder's name.
	pathName     = "path"
	trustName    = "artifact.json"
	keychainName = "keychain"
	// linkName is the link to artifacts while it is made, renamed to pages once the folder has
	// moved: a stop between the two leaves it, and says that the artifacts folder is the step's.
	linkName = "pages.1.0.0-link"
)

// folders is the home as given and its other spellings: resolved, and as its volume spells it.
type folders struct {
	home, resolved, onDisk string
}

func newFolders(home string) (folders, error) {
	resolved, err := filepath.EvalSymlinks(home)
	if err != nil {
		return folders{}, fmt.Errorf("resolve the home: %w", err)
	}
	return folders{home: filepath.Clean(home), resolved: resolved, onDisk: fsx.OnDiskPath(resolved)}, nil
}

func (f folders) pages() string     { return filepath.Join(f.home, pagesName) }
func (f folders) artifacts() string { return filepath.Join(f.home, artifactsName) }

// spellings are the folder name in the home's three spellings, without repeats, on-disk first.
func (f folders) spellings(name string) []string {
	var out []string
	for _, h := range []string{f.onDisk, f.resolved, f.home} {
		if p := filepath.Join(h, name); !slices.Contains(out, p) {
			out = append(out, p)
		}
	}
	return out
}

// mapping says where a path in a folder of the home is after it is renamed: each spelling of the
// old name, matched as APFS does without regard to case, and the same spelling of the new one.
type mapping []struct{ from, to string }

func (f folders) mapping(from, to string) mapping {
	var m mapping
	for _, h := range []string{f.onDisk, f.resolved, f.home} {
		from := filepath.Join(h, from)
		if !slices.ContainsFunc(m, func(r struct{ from, to string }) bool { return r.from == from }) {
			m = append(m, struct{ from, to string }{from, filepath.Join(h, to)})
		}
	}
	return m
}

// moved is p after the move, and whether it changes.
func (m mapping) moved(p string) (string, bool) {
	for _, r := range m {
		if rest, ok := below(r.from, p); ok {
			return r.to + rest, true
		}
	}
	return p, false
}

// isNew reports whether p is in the new folder.
func (m mapping) isNew(p string) bool {
	return slices.ContainsFunc(m, func(r struct{ from, to string }) bool { _, ok := below(r.to, p); return ok })
}

// below is what follows root in p, "" or "/…", if p is root or in it, case ignored.
func below(root, p string) (string, bool) {
	if len(p) < len(root) || !strings.EqualFold(p[:len(root)], root) {
		return "", false
	}
	if rest := p[len(root):]; rest == "" || rest[0] == '/' {
		return rest, true
	}
	return "", false
}

// The pages folder as the step finds it.
type place int

const (
	// none: there is no pages folder.
	none place = iota
	// folder: pages is a folder, to be renamed.
	folder
	// elsewhere: pages is a link to somewhere else, such as another volume: the link is renamed,
	// and the files stay where they are.
	elsewhere
	// renamed: the step had renamed the folder and stopped before pages was its link.
	renamed
	// linked: pages is the link to artifacts. Only the data is left to do.
	linked
)

// disk is the pages folder and what is in the way of the move: an artifacts that the step did
// not make, a pages that is neither a folder nor a link.
type disk struct {
	place    place
	inTheWay []string
}

func (f folders) look() (disk, error) {
	pages, artifacts := f.pages(), f.artifacts()
	pfi, perr := os.Lstat(pages)
	_, aerr := os.Lstat(artifacts)
	_, lerr := os.Lstat(filepath.Join(f.home, linkName))
	for _, err := range []error{perr, aerr, lerr} {
		if err != nil && !errors.Is(err, fs.ErrNotExist) {
			return disk{}, err
		}
	}
	var d disk
	switch {
	case perr == nil && pfi.Mode()&os.ModeSymlink != 0 && f.linksToArtifacts(pages):
		d.place = linked
		return d, nil
	case perr != nil && aerr == nil && lerr == nil:
		d.place = renamed
		return d, nil
	case perr == nil && pfi.Mode()&os.ModeSymlink != 0:
		d.place = elsewhere
	case perr == nil && pfi.IsDir():
		d.place = folder
	case perr == nil:
		d.inTheWay = append(d.inTheWay, pages)
	}
	if aerr == nil {
		d.inTheWay = append(d.inTheWay, artifacts)
	}
	return d, nil
}

// linksToArtifacts reports whether the link at pages leads to the artifacts folder.
func (f folders) linksToArtifacts(pages string) bool {
	target, err := os.Readlink(pages)
	if err != nil {
		return false
	}
	if !filepath.IsAbs(target) {
		target = filepath.Join(f.home, target)
	}
	if strings.EqualFold(filepath.Clean(target), f.artifacts()) {
		return true
	}
	a, err := os.Stat(pages)
	b, err2 := os.Stat(f.artifacts())
	return err == nil && err2 == nil && os.SameFile(a, b)
}

// putAside renames what is in the way of the move, with what names files in it: an artifacts that
// the user made, never merged into or overwritten, and a pages that is a file. It is done before
// the move begins, each as a change of its own: once it is aside, the home is one that never had
// it there. The rows change before the name, which is free until then, so a stop part way is
// finished by the next start; a failure is too, and stops this one.
func putAside(ctx context.Context, h *Home, f folders, storage string) error {
	d, err := f.look()
	if err != nil {
		return err
	}
	for _, p := range d.inTheWay {
		to, err := asideName(p)
		if err != nil {
			return err
		}
		m := f.mapping(filepath.Base(p), filepath.Base(to))
		err = rekeyStorage(h, storage, m, "aside rekeyed one")
		if err == nil {
			err = h.BackupDB(ctx)
		}
		if err == nil {
			err = inTx(ctx, h, func(tx *sql.Tx) error { return rewriteTables(ctx, tx, m) })
		}
		if err == nil {
			err = stopAt("aside committed")
		}
		if err == nil {
			err = os.Rename(p, to)
		}
		if err == nil {
			err = syncDir(f.home)
		}
		if err != nil {
			return fmt.Errorf("%w: put %s aside as %s: %w", errNotPutBack, p, to, err)
		}
		h.Log.Warn("upgrade: something was in the way of the artifacts folder; it is kept under another name", "was", p, "now", to)
	}
	return nil
}

func inTx(ctx context.Context, h *Home, do func(*sql.Tx) error) error {
	tx, err := h.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	if err := do(tx); err != nil {
		return err
	}
	return tx.Commit()
}

// swap makes the folder artifacts and pages a link to it, and returns what undoes that. The link
// is made under linkName first, so that a stop after the rename leaves a sign of it (renamed).
func (f folders) swap(d disk) (undo func() error, err error) {
	pages, artifacts, link := f.pages(), f.artifacts(), filepath.Join(f.home, linkName)
	var undos []func() error
	undo = func() error {
		var errs []error
		for i := len(undos) - 1; i >= 0; i-- {
			errs = append(errs, undos[i]())
		}
		return errors.Join(errs...)
	}
	defer func() {
		if err != nil {
			if back := undo(); back != nil {
				err = fmt.Errorf("%w: %w; %w", errNotPutBack, err, back)
			}
		}
	}()
	if d.place == linked {
		// A link whose folder is gone.
		if _, err := os.Stat(pages); errors.Is(err, fs.ErrNotExist) {
			if err := os.Mkdir(artifacts, 0o700); err != nil {
				return nil, err
			}
			undos = append(undos, func() error { return os.Remove(artifacts) })
		}
		return undo, nil
	}
	if d.place != renamed {
		if err := os.Remove(link); err != nil && !errors.Is(err, fs.ErrNotExist) {
			return nil, err
		}
		// Relative, so that the home can be moved or copied whole.
		if err := os.Symlink(artifactsName, link); err != nil {
			return nil, fmt.Errorf("make the link at %s: %w", pages, err)
		}
		undos = append(undos, func() error { return os.Remove(link) })
		if d.place == none {
			err = os.Mkdir(artifacts, 0o700)
			undos = append(undos, func() error { return os.Remove(artifacts) })
		} else {
			err = os.Rename(pages, artifacts)
			undos = append(undos, func() error { return os.Rename(artifacts, pages) })
		}
		if err != nil {
			undos = undos[:len(undos)-1]
			return nil, fmt.Errorf("rename %s to %s: %w", pages, artifacts, err)
		}
		if err := stopAt("renamed"); err != nil {
			return nil, err
		}
	}
	if err := os.Rename(link, pages); err != nil {
		return nil, fmt.Errorf("leave a link at %s: %w", pages, err)
	}
	undos = append(undos, func() error { return os.Rename(pages, link) })
	// The names are on the disk before the database says that they changed.
	return undo, syncDir(f.home)
}

// asideName is a free name beside p to put p aside under.
func asideName(p string) (string, error) {
	for i := 1; i < 100; i++ {
		to := p + ".before-1.0.0"
		if i > 1 {
			to += fmt.Sprintf("-%d", i)
		}
		if _, err := os.Lstat(to); errors.Is(err, fs.ErrNotExist) {
			return to, nil
		}
	}
	return "", fmt.Errorf("no free name to put %s aside under", p)
}

// syncDir has the volume write the folder's names down, so that a power cut cannot leave the
// database newer than the folder.
func syncDir(dir string) error {
	d, err := os.Open(dir)
	if err != nil {
		return err
	}
	defer func() { _ = d.Close() }()
	if _, err := unix.FcntlInt(d.Fd(), unix.F_FULLFSYNC, 0); err != nil {
		return d.Sync()
	}
	return nil
}

// storageName is the name of the storage folder of the page at path: a hash of the path.
func storageName(path string) string {
	sum := sha256.Sum256([]byte(path))
	return hex.EncodeToString(sum[:16])
}

// ownerName is a storage folder's name, as a keychain file holds it.
var ownerName = regexp.MustCompile(`^[0-9a-f]{32}$`)

// rekeyStorage gives each storage folder of a page in the folder that m renames the page's new path
// and the name that follows from it. The folder is renamed, never copied: two folders that named the same
// Keychain items could each have them deleted. A folder whose new name is taken, by another
// spelling of the same page, stays as it is: the page store read the other one already.
func rekeyStorage(h *Home, storage string, m mapping, stage string) error {
	entries, err := os.ReadDir(storage)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	for _, e := range entries {
		if !e.IsDir() {
			continue
		}
		dir := filepath.Join(storage, e.Name())
		b, err := os.ReadFile(filepath.Join(dir, pathName))
		if err != nil {
			continue // the page store does not know it as a page's either
		}
		key := string(b)
		to, ok := m.moved(key)
		if !ok && !m.isNew(key) {
			continue
		}
		want := storageName(to)
		if e.Name() == want && to == key {
			continue
		}
		target := filepath.Join(storage, want)
		if e.Name() != want {
			if _, err := os.Lstat(target); err == nil {
				h.Log.Warn("upgrade: a page has two storage folders, one under another spelling of its path; the one the app read stays, the other as it was",
					"read", target, "kept", dir)
				continue
			}
		}
		// Every key saved for the page has a marker until it is deleted.
		owner := filepath.Join(dir, keychainName)
		if _, err := os.Stat(owner); errors.Is(err, fs.ErrNotExist) && hasKeys(dir) {
			if !ownerName.MatchString(e.Name()) {
				continue // no name the page store would give
			}
			if err := pagestorage.WriteAtomic(owner, []byte(e.Name())); err != nil {
				return err
			}
		}
		if to != key {
			if err := pagestorage.WriteAtomic(filepath.Join(dir, pathName), []byte(to)); err != nil {
				return err
			}
		}
		if e.Name() != want {
			if err := os.Rename(dir, target); err != nil {
				return err
			}
			if err := stopAt(stage); err != nil {
				return err
			}
		}
	}
	return nil
}

// hasKeys reports whether the storage folder has the marker of a key in the Keychain.
func hasKeys(dir string) bool {
	entries, _ := os.ReadDir(dir)
	return slices.ContainsFunc(entries, func(e fs.DirEntry) bool { return strings.HasPrefix(e.Name(), "credential-") })
}

// rewriteTables gives the rows that name a path in the folder that m renames the new one.
func rewriteTables(ctx context.Context, tx *sql.Tx, m mapping) error {
	type change struct {
		query string
		args  []any
	}
	var changes []change
	read := func(q string, scan func(*sql.Rows) error) error {
		rows, err := tx.QueryContext(ctx, q)
		if err != nil {
			return err
		}
		defer func() { _ = rows.Close() }()
		for rows.Next() {
			if err := scan(rows); err != nil {
				return err
			}
		}
		return rows.Err()
	}
	// The files of artifacts.
	if err := read(`SELECT artifact_id, position, path FROM artifact_files`, func(r *sql.Rows) error {
		var id, path string
		var pos int
		if err := r.Scan(&id, &pos, &path); err != nil {
			return err
		}
		if to, ok := m.moved(path); ok {
			changes = append(changes, change{`UPDATE artifact_files SET path = ? WHERE artifact_id = ? AND position = ?`, []any{to, id, pos}})
		}
		return nil
	}); err != nil {
		return err
	}
	// The files beside an artifact's that going back to a version had begun to write.
	if err := read(`SELECT id, temps FROM artifact_swaps`, func(r *sql.Rows) error {
		var id int64
		var text string
		if err := r.Scan(&id, &text); err != nil {
			return err
		}
		var temps []string
		if err := json.Unmarshal([]byte(text), &temps); err != nil {
			return nil // the artifact store reports it, as it did
		}
		changed := false
		for i, t := range temps {
			if to, ok := m.moved(t); ok {
				temps[i], changed = to, true
			}
		}
		if changed {
			b, err := json.Marshal(temps)
			if err != nil {
				return err
			}
			changes = append(changes, change{`UPDATE artifact_swaps SET temps = ? WHERE id = ?`, []any{string(b), id}})
		}
		return nil
	}); err != nil {
		return err
	}
	// The threads that showed or wrote a page. Two spellings of one path become one row.
	if err := read(`SELECT path, thread_id, how, first_at, updated_at FROM page_owners`, func(r *sql.Rows) error {
		var path, thread, how string
		var first, updated int64
		if err := r.Scan(&path, &thread, &how, &first, &updated); err != nil {
			return err
		}
		if to, ok := m.moved(path); ok {
			changes = append(changes,
				change{`DELETE FROM page_owners WHERE path = ? AND thread_id = ?`, []any{path, thread}},
				change{`INSERT INTO page_owners (path, thread_id, how, first_at, updated_at) VALUES (?, ?, ?, ?, ?)
					ON CONFLICT (path, thread_id) DO UPDATE SET
						how = CASE WHEN excluded.updated_at > updated_at THEN excluded.how ELSE how END,
						first_at = min(first_at, excluded.first_at), updated_at = max(updated_at, excluded.updated_at)`,
					[]any{to, thread, how, first, updated}})
		}
		return nil
	}); err != nil {
		return err
	}
	// The user's answers, which no store reads after this step: they are kept with the paths
	// they are about, for a person who goes back by hand. Of two spellings that become one, the
	// newer answer wins, and of two at one time the refusal.
	if err := read(`SELECT path, allowed, updated_at FROM page_consent`, func(r *sql.Rows) error {
		var path string
		var allowed, at int64
		if err := r.Scan(&path, &allowed, &at); err != nil {
			return err
		}
		if to, ok := m.moved(path); ok {
			changes = append(changes,
				change{`DELETE FROM page_consent WHERE path = ?`, []any{path}},
				change{`INSERT INTO page_consent (path, allowed, updated_at) VALUES (?, ?, ?)
					ON CONFLICT (path) DO UPDATE SET
						allowed = CASE WHEN excluded.updated_at > updated_at THEN excluded.allowed
							WHEN excluded.updated_at < updated_at THEN allowed
							ELSE min(allowed, excluded.allowed) END,
						updated_at = max(updated_at, excluded.updated_at)`,
					[]any{to, allowed, at}})
		}
		return nil
	}); err != nil {
		return err
	}
	// The tabs of the layout: a file tab's path, a terminal's folder.
	for _, t := range []struct{ table, key string }{{"layout_spaces", "id"}, {"layout_threads", "thread_id"}} {
		if err := read(`SELECT `+t.key+`, doc FROM `+t.table, func(r *sql.Rows) error {
			var key, doc string
			if err := r.Scan(&key, &doc); err != nil {
				return err
			}
			if to, ok := movedJSON(doc, m); ok {
				changes = append(changes, change{`UPDATE ` + t.table + ` SET doc = ? WHERE ` + t.key + ` = ?`, []any{to, key}})
			}
			return nil
		}); err != nil {
			return err
		}
	}
	for _, c := range changes {
		if _, err := tx.ExecContext(ctx, c.query, c.args...); err != nil {
			return err
		}
	}
	return nil
}

// fileTabKey starts the identity key of a file tab, before its path: layout.Identify's "file" kind
// as it was when this step was written, frozen here so that the step never changes with it.
const fileTabKey = "file:"

// movedString is s moved when it is a path in the renamed folder or a file tab's key for one.
func movedString(s string, m mapping) (string, bool) {
	prefix, p := "", s
	if rest, ok := strings.CutPrefix(s, fileTabKey); ok {
		prefix, p = fileTabKey, rest
	}
	if !strings.HasPrefix(p, "/") {
		return "", false
	}
	to, ok := m.moved(p)
	return prefix + to, ok
}

// movedJSON is doc with every string in it that is a path in the renamed folder moved, and whether
// one was. A doc that does not parse stays as it is: the layout repairs it as it did.
func movedJSON(doc string, m mapping) (string, bool) {
	lower := strings.ToLower(doc)
	if !slices.ContainsFunc(m, func(r struct{ from, to string }) bool { return strings.Contains(lower, strings.ToLower(r.from)) }) {
		return doc, false
	}
	dec := json.NewDecoder(strings.NewReader(doc))
	dec.UseNumber()
	var v any
	if err := dec.Decode(&v); err != nil {
		return doc, false
	}
	changed := false
	var walk func(v any) any
	walk = func(v any) any {
		switch x := v.(type) {
		case string:
			if to, ok := movedString(x, m); ok {
				changed = true
				return to
			}
		case []any:
			for i := range x {
				x[i] = walk(x[i])
			}
		case map[string]any:
			for k := range x {
				x[k] = walk(x[k])
			}
		}
		return v
	}
	v = walk(v)
	if !changed {
		return doc, false
	}
	var b strings.Builder
	enc := json.NewEncoder(&b)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(v); err != nil {
		return doc, false
	}
	return strings.TrimSuffix(b.String(), "\n"), true
}
