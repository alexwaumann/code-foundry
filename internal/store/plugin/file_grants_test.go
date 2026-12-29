package plugin_test

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/fsx"
	"github.com/alexwaumann/code-foundry/internal/pageop"
	"github.com/alexwaumann/code-foundry/internal/pageop/pageoptest"
	"github.com/alexwaumann/code-foundry/internal/preview"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// shownFiles is what the user showed in which tab, as internal/store/filegrant tells the manager:
// a file of the reader's File view, until it is taken back.
type shownFiles struct {
	mu      sync.Mutex
	shown   map[string]string // tab → the file, where its links lead
	watched map[string]int    // tab → its views on screen (Watch)
}

func (s *shownFiles) show(tab, file string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.shown[tab] = file
}

func (s *shownFiles) end(tab string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.shown, tab)
}

func (s *shownFiles) Grant(tab, kind, path string) fsx.Grant {
	s.mu.Lock()
	defer s.mu.Unlock()
	file := s.shown[tab]
	if kind != plugin.SurfaceKind("reader", "file") || file == "" || file != fsx.RealPath(path) {
		return nil
	}
	return shownFile{s: s, tab: tab, file: file}
}

func (s *shownFiles) Watch(tab string) func() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.watched[tab]++
	return func() {
		s.mu.Lock()
		defer s.mu.Unlock()
		s.watched[tab]--
	}
}

func (s *shownFiles) onScreen(tab string) int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.watched[tab]
}

// ShowablePlace is every place but those called never.env.
func (s *shownFiles) ShowablePlace(path string) bool { return filepath.Base(path) != "never.env" }

type shownFile struct {
	s         *shownFiles
	tab, file string
}

func (g shownFile) Covers(path string) bool {
	g.s.mu.Lock()
	defer g.s.mu.Unlock()
	return g.s.shown[g.tab] == g.file && fsx.RealPath(path) == g.file
}

// grantedMatch is file.match, which says only whether it was given a grant (as more).
type grantedMatch struct{}

func (grantedMatch) Normalize(*pageapi.FileMatchArgs) error { return nil }

func (grantedMatch) Read(ctx context.Context, _ pageapi.FileMatchArgs) (pageapi.FileMatches, error) {
	return pageapi.FileMatches{Items: []pageapi.FileMatch{}, More: fsx.GrantOf(ctx) != nil}, nil
}

// grantedSearch is file.search, the same.
type grantedSearch struct{}

func (grantedSearch) Normalize(*pageapi.FileMatchTextArgs) error { return nil }

func (grantedSearch) Read(ctx context.Context, _ pageapi.FileMatchTextArgs) (pageapi.TextMatches, error) {
	return pageapi.TextMatches{Items: []pageapi.TextFileMatch{}, More: fsx.GrantOf(ctx) != nil}, nil
}

// grantEnv is the reader plugin with the reads and the hold of a file, where pages may read no
// file whose name ends in .env, and the user showed one to the view of tab t-1.
type grantEnv struct {
	*ownFileEnv
	shown                      *shownFiles
	links                      *preview.PageLinks
	secret, link, never, other string
}

func newGrantEnv(t *testing.T) *grantEnv {
	t.Helper()
	dir, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	g := &grantEnv{shown: &shownFiles{shown: map[string]string{}, watched: map[string]int{}},
		secret: filepath.Join(dir, "secret.env"), never: filepath.Join(dir, "never.env"),
		other: filepath.Join(dir, "other.env"), link: filepath.Join(dir, "link.md")}
	for _, f := range []string{g.secret, g.never, g.other} {
		if err := os.WriteFile(f, []byte("key="+filepath.Base(f)+"\n"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Symlink(g.secret, g.link); err != nil {
		t.Fatal(err)
	}
	refused := func(p string) bool { return strings.HasSuffix(fsx.RealPath(p), ".env") }
	deps := pageoptest.Deps()
	deps.Files = &fsx.Reader{Roots: fsx.ReadRoots{Home: dir}, Refused: refused, Sweep: func() func(string) bool { return refused }}
	g.links = preview.NewPageLinks(deps.Files, "", slog.New(slog.DiscardHandler))
	deps.Links = g.links
	all, err := pageop.Providers(deps)
	if err != nil {
		t.Fatal(err)
	}
	mine := []string{"file.stat", "file.read", "file.edit", "file.discard", "file.unsaved", "file.write"}
	providers := slices.DeleteFunc(all, func(p plugin.Provider) bool { return !slices.Contains(mine, p.Operation().Name) })
	providers = append(providers, plugin.OneShot(pageapi.MatchFiles, grantedMatch{}), plugin.OneShot(pageapi.MatchText, grantedSearch{}))
	r := newReaderEnvWith(t, func(o *plugin.Options) {
		o.Providers = providers
		o.FileRefused = refused
		o.FileGrants = g.shown
	})
	var written []string
	if err := command.RegisterFileWrite(r.reg, command.FileWriteDeps{Files: &recordedWrites{written: &written}, Unsaved: deps.Unsaved}); err != nil {
		t.Fatal(err)
	}
	g.ownFileEnv = &ownFileEnv{readerEnv: r, held: deps.Unsaved, written: &written}
	return g
}

// callIn runs one operation of v's page, which the window relays for the page in tab.
func (g *grantEnv) callIn(v *plugin.SurfaceView, tab, name string, args any) (json.RawMessage, error) {
	g.t.Helper()
	raw, err := json.Marshal(args)
	if err != nil {
		g.t.Fatal(err)
	}
	op, _ := pageapi.Lookup(name)
	res, err := g.m.CallFrontend(g.t.Context(), plugin.FrontendCall{Instance: v.Instance, Binding: v.PreferencesID, Version: v.Version,
		Command: name, ArgsJSON: string(raw), ReadOnly: op.Kind == pageapi.Read, Window: true, Tab: tab})
	return res.JSON, err
}

// fileRef is the reader's view of path in the window's layout tab called tab: "" for a tab that
// the window does not name, as for a thread, a page or the CLI.
func fileRef(path, tab string) plugin.SurfaceRef {
	return plugin.SurfaceRef{Plugin: "reader", Surface: "file", Target: "file:" + path, Tab: tab, Context: command.Context{ActiveThreadID: "s-1"}}
}

// A file that pages may not read opens in a plugin's view only in the tab where the user showed
// it, and only that page reads it there: by its name or a link to it, what it is and its
// contents, and the hold of its text. Not under another tab, though the page is the same, not
// for whoever runs a page's operations, not in a search, and not once the grant has ended.
func TestAShownFileIsItsTabsAlone(t *testing.T) {
	e := newGrantEnv(t)
	for _, c := range []struct {
		name, path, tab string
		want            error
	}{
		{"not shown", e.secret, "t-1", plugin.ErrNotShown},
		{"opened for no tab", e.secret, "", plugin.ErrNotShown},
		{"never shown", e.never, "t-1", plugin.ErrNeverShown},
		// Where it would be decides, and Show shows it once it is there.
		{"not there yet", filepath.Join(filepath.Dir(e.secret), "later.env"), "t-1", plugin.ErrNotShown},
	} {
		_, _, err := e.m.WatchSurface(t.Context(), fileRef(c.path, c.tab))
		if !errors.Is(err, c.want) || !errors.Is(err, plugin.ErrFailedPrecondition) || c.want != plugin.ErrNotShown && errors.Is(err, plugin.ErrNotShown) || c.want != plugin.ErrNeverShown && errors.Is(err, plugin.ErrNeverShown) {
			t.Errorf("%s: %v, want %v", c.name, err, c.want)
		}
	}

	e.shown.show("t-1", e.secret)
	view, model := e.next(e.watchRef(fileRef(e.secret, "t-1")))
	if model.Path != e.secret {
		t.Fatalf("the view is of %s", model.Path)
	}
	for _, c := range []struct{ tab, want string }{{"t-2", "another tab"}, {"", "no tab"}} {
		if _, _, err := e.m.WatchSurface(t.Context(), fileRef(e.secret, c.tab)); !errors.Is(err, plugin.ErrNotShown) {
			t.Errorf("the view in %s: %v", c.want, err)
		}
	}

	read := func(tab, path string) (string, error) {
		t.Helper()
		got, err := e.callIn(view, tab, "file.read", map[string]string{"path": path})
		if err != nil {
			return "", err
		}
		var part pageapi.FilePart
		if err := json.Unmarshal(got, &part); err != nil || part.Text == nil {
			t.Fatalf("file.read gave %s, %v", got, err)
		}
		return *part.Text, nil
	}
	for _, path := range []string{e.secret, e.link} {
		if text, err := read("t-1", path); err != nil || text != "key=secret.env\n" {
			t.Fatalf("its tab reads %s: %q, %v", path, text, err)
		}
	}
	got, err := e.callIn(view, "t-1", "file.stat", map[string]string{"path": e.secret})
	var info pageapi.FileInfo
	if err != nil || json.Unmarshal(got, &info) != nil || !info.Exists || info.Size == 0 || info.URL == "" {
		t.Fatalf("its tab's file.stat: %s, %v", got, err)
	}
	// Its address serves it to that page, as long as the grant lasts.
	serve := func() (int, string) {
		w := httptest.NewRecorder()
		e.links.ServeHTTP(w, httptest.NewRequest(http.MethodGet, info.URL, nil))
		return w.Code, w.Body.String()
	}
	if code, body := serve(); code != http.StatusOK || body != "key=secret.env\n" {
		t.Fatalf("its address: %d %q", code, body)
	}

	// A watch of it under its tab is that tab's own, and not one of the page under another.
	watchIn := func(tab string) plugin.ResourceSnapshot {
		t.Helper()
		ch, err := e.pageWatch(t.Context(), plugin.FrontendCall{Instance: view.Instance, Binding: view.PreferencesID, Version: view.Version,
			Command: "file.stat", ArgsJSON: `{"path":"` + e.secret + `"}`, Window: true, Tab: tab})
		if err != nil {
			return plugin.ResourceSnapshot{Err: err}
		}
		select {
		case v := <-ch:
			return v
		case <-t.Context().Done():
			t.Fatal("no value")
		}
		return plugin.ResourceSnapshot{}
	}
	if v := watchIn("t-1"); v.Err != nil || !strings.Contains(string(v.Data), `"exists":true`) {
		t.Fatalf("a watch in its tab: %s, %v", v.Data, v.Err)
	}
	if v := watchIn("t-2"); v.Err == nil || len(v.Data) > 0 {
		t.Errorf("a watch in another tab: %s, %v", v.Data, v.Err)
	}

	// What the page read under its tab is not kept for the same page under another.
	for _, tab := range []string{"t-2", ""} {
		for _, name := range []string{"file.read", "file.stat"} {
			if got, err := e.callIn(view, tab, name, map[string]string{"path": e.secret}); err == nil || strings.Contains(string(got), "secret.env\\n") {
				t.Errorf("%s in tab %q: %s, %v", name, tab, got, err)
			}
		}
	}
	if got, err := e.callBy(view, "file.read", map[string]string{"path": e.secret}, false); err == nil {
		t.Errorf("file.read for whoever runs the page's operations: %s", got)
	}
	// Nothing beside it: not another file there, and not a search.
	if _, err := read("t-1", e.other); err == nil {
		t.Error("its tab reads another file that pages may not read")
	}
	for name, args := range map[string]any{
		"file.match":  pageapi.FileMatchArgs{Checkouts: []string{filepath.Dir(e.secret)}, Query: "secret"},
		"file.search": pageapi.FileMatchTextArgs{Checkouts: []string{filepath.Dir(e.secret)}, Query: "key"},
	} {
		got, err := e.callIn(view, "t-1", name, args)
		var looked struct{ More bool }
		if err != nil || json.Unmarshal(got, &looked) != nil || looked.More {
			t.Errorf("%s is given the grant: %s, %v", name, got, err)
		}
	}

	// The hold of its text, as of any File tab's file.
	for _, c := range []struct {
		name string
		args map[string]string
	}{
		{"file.edit", map[string]string{"path": e.secret, "text": "key=mine\n"}},
		{"file.unsaved", map[string]string{"path": e.secret}},
		{"file.write", map[string]string{"path": e.secret}},
		{"file.edit", map[string]string{"path": e.secret, "text": "key=again\n"}},
		{"file.discard", map[string]string{"path": e.secret}},
	} {
		if _, err := e.callIn(view, "t-2", c.name, c.args); err == nil {
			t.Errorf("%s in another tab", c.name)
		}
		if _, err := e.callIn(view, "t-1", c.name, c.args); err != nil {
			t.Fatalf("%s in its tab: %v", c.name, err)
		}
	}
	if want := []string{e.secret + ": key=mine\n"}; !slices.Equal(*e.written, want) {
		t.Fatalf("wrote %q", *e.written)
	}

	// Once the grant ends, the page in its tab reads nothing of it and holds nothing.
	if _, err := e.held.Edit(e.secret, e.secret, "key=held\n", ""); err != nil {
		t.Fatal(err)
	}
	e.shown.end("t-1")
	for _, name := range []string{"file.read", "file.stat", "file.unsaved"} {
		if got, err := e.callIn(view, "t-1", name, map[string]string{"path": e.secret}); err == nil || strings.Contains(string(got), "key=") {
			t.Errorf("%s after the grant ended: %s, %v", name, got, err)
		}
	}
	if code, body := serve(); code == http.StatusOK || strings.Contains(body, "key=") {
		t.Errorf("its address after the grant ended: %d %q", code, body)
	}
	if _, _, err := e.m.WatchSurface(t.Context(), fileRef(e.secret, "t-1")); !errors.Is(err, plugin.ErrNotShown) {
		t.Errorf("the view after the grant ended: %v", err)
	}
}

// A view whose file is no longer shown in its tab is refused at once (Manager.ReattachTab): its
// stream ends with ErrNotShown, and the window draws the Show button. The views of other tabs go on.
func TestALapsedTabIsAskedAgain(t *testing.T) {
	e := newGrantEnv(t)
	e.shown.show("t-1", e.secret)
	lapsed := e.watchRef(fileRef(e.secret, "t-1"))
	e.next(lapsed)
	plain := filepath.Join(filepath.Dir(e.secret), "notes.md")
	if err := os.WriteFile(plain, []byte("notes\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	other := e.watchRef(fileRef(plain, "t-2"))
	e.next(other)

	if n := e.shown.onScreen("t-1"); n != 1 {
		t.Fatalf("the File tab's view is on screen %d times", n)
	}
	e.shown.end("t-1")
	e.m.ReattachTab("t-1")
	u := lapsed.until("the refusal", func(u plugin.SurfaceUpdate) bool { return u.Err != nil })
	if !errors.Is(u.Err, plugin.ErrNotShown) {
		t.Fatalf("the stream ended with %v", u.Err)
	}
	if _, ok := <-lapsed.ch; ok {
		t.Error("the stream goes on after its refusal")
	}
	select {
	case u, ok := <-other.ch:
		if !ok || u.Err != nil {
			t.Errorf("the view of another tab ended: %v", u.Err)
		}
	default:
	}
	// Its view is off screen once its stream ended, and the other's once the window lets it go.
	other.cancel()
	for deadline := time.Now().Add(5 * time.Second); e.shown.onScreen("t-1") != 0 || e.shown.onScreen("t-2") != 0; time.Sleep(time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatalf("on screen: t-1 %d, t-2 %d", e.shown.onScreen("t-1"), e.shown.onScreen("t-2"))
		}
	}
}

// Attaching to an instance by its key is checked as opening it is. The view of a File tab whose
// file pages may not read is the window's alone: in the tab the file is shown in, or in one that
// shows the view now when the window names none. Another caller is refused it, though the file
// is shown, and so is a shot of it or an action on it. A file that pages may read is everybody's.
func TestAttachingIsCheckedAsOpening(t *testing.T) {
	e := newGrantEnv(t)
	e.shown.show("t-1", e.secret)
	shown := e.watchRef(fileRef(e.secret, "t-1"))
	view, _ := e.next(shown)
	key := view.Instance
	byKey := func(window bool, tab string) error {
		ctx, cancel := context.WithCancel(t.Context())
		defer cancel()
		_, _, err := e.m.WatchSurface(ctx, plugin.SurfaceRef{Instance: key, Window: window, Tab: tab})
		return err
	}
	for _, c := range []struct {
		name   string
		window bool
		tab    string
		want   error
	}{
		{"the window, in the tab", true, "t-1", nil},
		{"the window, naming no tab, while the tab shows it", true, "", nil},
		{"the window, in another tab", true, "t-2", plugin.ErrNotShown},
		{"another caller", false, "", plugin.ErrNotShown},
		{"another caller, naming the tab", false, "t-1", plugin.ErrNotShown},
	} {
		if err := byKey(c.window, c.tab); !errors.Is(err, c.want) || c.want == nil && err != nil {
			t.Errorf("%s: %v, want %v", c.name, err, c.want)
		}
	}
	if err := e.m.Attachable(key, false); !errors.Is(err, plugin.ErrNotShown) {
		t.Errorf("a shot for another caller: %v", err)
	}
	if err := e.m.Attachable(key, true); err != nil {
		t.Errorf("a shot for the window: %v", err)
	}
	if _, err := e.m.Act(t.Context(), plugin.ActRequest{Instance: key, Action: "any"}); !errors.Is(err, plugin.ErrNotShown) {
		t.Errorf("an action of another caller: %v", err)
	}

	plain := filepath.Join(filepath.Dir(e.secret), "notes.md")
	if err := os.WriteFile(plain, []byte("notes\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	open, _ := e.next(e.watchRef(fileRef(plain, "t-2")))
	if err := e.m.Attachable(open.Instance, false); err != nil {
		t.Errorf("a file that pages may read: %v", err)
	}

	// Once no tab shows it, a tab that the window does not name stands in for none.
	shown.cancel()
	for deadline := time.Now().Add(5 * time.Second); e.shown.onScreen("t-1") != 0; time.Sleep(time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatal("the tab's view is still on screen")
		}
	}
	if err := byKey(true, ""); !errors.Is(err, plugin.ErrNotShown) {
		t.Errorf("the window, naming no tab, once none shows it: %v", err)
	}
}
