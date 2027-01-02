package plugin_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/fsx/fsxtest"
	"github.com/alexwaumann/code-foundry/internal/pagestorage"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk"
)

// readerEnv runs "reader", a page plugin whose surfaces draw tabs of the app.
type readerEnv struct {
	*env
	dir   string
	facts *fakeFacts
}

func newReaderEnv(t *testing.T, refused func(string) bool) *readerEnv {
	t.Helper()
	return newReaderEnvWith(t, func(o *plugin.Options) { o.FileRefused = refused })
}

func newReaderEnvWith(t *testing.T, more func(*plugin.Options)) *readerEnv {
	t.Helper()
	facts := &fakeFacts{
		threads:   map[string]plugin.ThreadFacts{"s-1": {ID: "s-1", ProjectID: "p-1"}, "s-2": {ID: "s-2", ProjectID: "p-1"}},
		checkouts: map[string]string{"/wt/one": "p-1", "/wt/two": "p-2"},
	}
	e := newEnv(t, func(o *plugin.Options) { o.Facts = facts; more(o) })
	e.start()
	r := &readerEnv{env: e, dir: t.TempDir(), facts: facts}
	r.install(1)
	return r
}

func (r *readerEnv) install(version int) {
	r.t.Helper()
	if err := os.MkdirAll(filepath.Join(r.dir, "ui"), 0o700); err != nil {
		r.t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(r.dir, "ui", "index.html"), []byte("<p>file</p>"), 0o600); err != nil {
		r.t.Fatal(err)
	}
	manifest := fmt.Sprintf(`{"name":"reader","protocol":2,"version":"1.0.0","surfaces":[
		{"id":"file","title":"File","scope":"file","provides":"file","gallery":true,"entry":"ui/index.html","preferenceVersion":%d},
		{"id":"pics","title":"Pictures","scope":"file","provides":"file","gallery":true,"files":["*.png"],"entry":"ui/index.html"},
		{"id":"table","title":"Table","scope":"file","provides":"file","files":["*.csv","*.tsv"],"entry":"ui/index.html"},
		{"id":"diff","title":"Diff","scope":"worktree","provides":"diff","entry":"ui/index.html"},
		{"id":"pr","title":"Pull request","scope":"pr","provides":"pr","entry":"ui/index.html"},
		{"id":"review","title":"Review","scope":"pr","entry":"ui/index.html"},
		{"id":"board","title":"Board","scope":"global","entry":"ui/index.html"},
		{"id":"home","title":"Home","scope":"project","entry":"ui/index.html"},
		{"id":"team","title":"Team","scope":"workspace","entry":"ui/index.html"}]}`, version)
	if err := os.WriteFile(filepath.Join(r.dir, "plugin.json"), []byte(manifest), 0o600); err != nil {
		r.t.Fatal(err)
	}
	if _, err := r.m.Dev(context.Background(), r.dir, true, false, false); err != nil {
		r.t.Fatal(err)
	}
	r.waitState("reader", plugin.StateRunning)
}

// open is the page of path opened from a thread, with what it is told of its place.
func (r *readerEnv) open(path, thread string) (*plugin.SurfaceView, pluginsdk.UiContext) {
	r.t.Helper()
	return r.next(r.watch(path, thread))
}

func (r *readerEnv) watch(path, thread string) *watcher {
	r.t.Helper()
	return r.watchTarget("file", "file:"+path, thread)
}

// watchTarget opens what the app's own tab of target shows, linked to thread.
func (r *readerEnv) watchTarget(surface, target, thread string) *watcher {
	r.t.Helper()
	return r.watchRef(plugin.SurfaceRef{Plugin: "reader", Surface: surface, Target: target, Context: command.Context{ActiveThreadID: thread}})
}

func (r *readerEnv) watchRef(ref plugin.SurfaceRef) *watcher {
	r.t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	r.t.Cleanup(cancel)
	key, ch, err := r.m.WatchSurface(ctx, ref)
	if err != nil {
		r.t.Fatal(err)
	}
	return &watcher{t: r.t, key: key, ch: ch, cancel: cancel}
}

// next is the next page that w brings.
func (r *readerEnv) next(w *watcher) (*plugin.SurfaceView, pluginsdk.UiContext) {
	r.t.Helper()
	v := w.view("page", func(v *plugin.SurfaceView) bool { return v.Frontend != nil && v.PreferencesID != "" })
	var model pluginsdk.UiContext
	if err := json.Unmarshal(v.Frontend.Context, &model); err != nil {
		r.t.Fatal(err)
	}
	return v, model
}

// A file view that is for some files draws only those: the app keeps the others.
func TestFileSurfaceFiles(t *testing.T) {
	e := newReaderEnv(t, nil)
	if _, model := e.next(e.watchTarget("table", "file:/wt/one/DATA.CSV", "s-1")); model.Path != "/wt/one/DATA.CSV" {
		t.Fatalf("context %+v", model)
	}
	_, _, err := e.m.WatchSurface(context.Background(), plugin.SurfaceRef{Plugin: "reader", Surface: "table", Target: "file:/wt/one/notes.md"})
	if !errors.Is(err, plugin.ErrInvalidArgument) || !strings.Contains(err.Error(), "table is for *.csv, *.tsv: notes.md is not one of them") {
		t.Fatalf("notes.md: %v", err)
	}
}

func TestFileSurfaceContext(t *testing.T) {
	e := newReaderEnv(t, nil)
	one, first := e.open("/wt/one/src/a.go", "s-1")
	two, second := e.open("/wt/one/src/a.go", "s-2")
	if want := (pluginsdk.UiContext{Path: "/wt/one/src/a.go", ProjectID: "p-1", WorktreePath: "/wt/one", PathInWorktree: "src/a.go", ThreadID: "s-1"}); first != want {
		t.Fatalf("context %+v, want %+v", first, want)
	}
	if one.Instance == two.Instance || second.ThreadID != "s-2" {
		t.Fatalf("one file opened from two threads is one instance: %s, %+v", two.Instance, second)
	}
	// The second open changed nothing for the first.
	if again, model := e.open("/wt/one/src/a.go", "s-1"); again.Instance != one.Instance || model != first {
		t.Fatalf("the first thread's page now has %s %+v", again.Instance, model)
	}
	// The checkout is the file's own, not its thread's.
	if _, model := e.open("/wt/two/b.go", "s-1"); model.ProjectID != "p-2" || model.WorktreePath != "/wt/two" || model.ThreadID != "s-1" {
		t.Fatalf("a file of another project: %+v", model)
	}
	if _, model := e.open("/etc/hosts", "gone"); model != (pluginsdk.UiContext{Path: "/etc/hosts"}) {
		t.Fatalf("a file of no project, with a thread that is gone: %+v", model)
	}
}

// A file view writes the file's folder with ~ as the app does, without asking for the home folder.
func TestFileSurfaceHome(t *testing.T) {
	// The plugin's own folder must be in it too.
	home, err := filepath.EvalSymlinks(os.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	e := newReaderEnvWith(t, func(o *plugin.Options) { o.Home = home })
	if _, model := e.open(filepath.Join(home, "notes.md"), "s-1"); model.Home != home || model.Path != filepath.Join(home, "notes.md") {
		t.Fatalf("context %+v", model)
	}
	if _, model := e.open("/wt/one/a.go", ""); model.Home != home {
		t.Fatalf("a file outside the home folder: context %+v", model)
	}
}

// The path in the checkout is Git's, whatever spelling the file was opened by.
func TestFileSurfacePathInWorktree(t *testing.T) {
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	fsxtest.NeedInsensitive(t, root)
	for _, f := range []string{"src/Main.go", "docs/" + fsxtest.ResumeNFD} {
		if err := os.MkdirAll(filepath.Join(root, filepath.Dir(f)), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(root, f), nil, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	e := newReaderEnv(t, nil)
	e.facts.checkouts[root] = "p-3"
	for _, tt := range []struct{ open, want string }{
		{"src/Main.go", "src/Main.go"},
		{"SRC/main.go", "src/Main.go"},
		{"docs/" + fsxtest.ResumeNFD, "docs/" + fsxtest.ResumeNFC},
		{"src/gone.go", "src/gone.go"},
	} {
		if _, model := e.open(filepath.Join(root, tt.open), ""); model.PathInWorktree != tt.want || model.Path != filepath.Join(root, tt.open) {
			t.Errorf("%s: %+v, want %s", tt.open, model, tt.want)
		}
	}
}

// What an instance says of its file never changes, so a page whose file gets another place
// goes on as another instance, in the same stream.
func TestFileSurfaceFollowsItsCheckout(t *testing.T) {
	e := newReaderEnv(t, nil)
	change := func(f func()) {
		e.facts.mu.Lock()
		f()
		e.facts.mu.Unlock()
		e.m.ContextsChanged()
	}
	const path = "/new/trees/b/a.go"
	w, other := e.watch(path, "s-1"), e.watch("/wt/one/a.go", "s-1")
	last, model := e.next(w)
	if want := (pluginsdk.UiContext{Path: path, ThreadID: "s-1"}); model != want {
		t.Fatalf("in no checkout: %+v", model)
	}
	e.next(other)
	for _, tt := range []struct {
		name   string
		change func()
		want   pluginsdk.UiContext
	}{
		{"its project is added", func() { e.facts.checkouts["/new"] = "p-3" },
			pluginsdk.UiContext{Path: path, ThreadID: "s-1", ProjectID: "p-3", WorktreePath: "/new", PathInWorktree: "trees/b/a.go"}},
		{"a worktree is added around it", func() { e.facts.checkouts["/new/trees/b"] = "p-3" },
			pluginsdk.UiContext{Path: path, ThreadID: "s-1", ProjectID: "p-3", WorktreePath: "/new/trees/b", PathInWorktree: "a.go"}},
		{"the worktree is removed", func() { delete(e.facts.checkouts, "/new/trees/b") },
			pluginsdk.UiContext{Path: path, ThreadID: "s-1", ProjectID: "p-3", WorktreePath: "/new", PathInWorktree: "trees/b/a.go"}},
		{"the project is removed", func() { delete(e.facts.checkouts, "/new") }, pluginsdk.UiContext{Path: path, ThreadID: "s-1"}},
		{"its thread is removed", func() { delete(e.facts.threads, "s-1") }, pluginsdk.UiContext{Path: path}},
	} {
		change(tt.change)
		next, model := e.next(w)
		if model != tt.want || next.Instance == last.Instance {
			t.Fatalf("%s: %s %+v, want %+v", tt.name, next.Instance, model, tt.want)
		}
		// The page it has now is the one that is mounted.
		own := `{}`
		if _, err := e.m.PagePreferences(next.Instance, next.PreferencesID, &own); err != nil {
			t.Fatalf("%s: %v", tt.name, err)
		}
		last = next
	}
	// Only its thread was the other file's business.
	if _, model := e.next(other); model != (pluginsdk.UiContext{Path: "/wt/one/a.go", ProjectID: "p-1", WorktreePath: "/wt/one", PathInWorktree: "a.go"}) {
		t.Fatalf("the other file: %+v", model)
	}
}

func TestFileSurfaceRefusals(t *testing.T) {
	e := newReaderEnv(t, func(path string) bool { return strings.HasSuffix(path, "/.env") })
	for _, tt := range []struct {
		surface, target string
		want            error
	}{
		{"file", "", plugin.ErrFailedPrecondition},
		{"file", "file:", plugin.ErrInvalidArgument},
		{"file", "file:src/a.go", plugin.ErrInvalidArgument},
		{"file", "file:/wt/../etc/hosts", plugin.ErrInvalidArgument},
		{"file", "file:/wt/one/", plugin.ErrInvalidArgument},
		{"file", "file:/", plugin.ErrInvalidArgument},
		{"file", "file:/wt/a\x00b", plugin.ErrInvalidArgument},
		{"file", "file:/" + strings.Repeat("a", 1023), plugin.ErrInvalidArgument},
		{"file", "item:/wt/one/a.go", plugin.ErrInvalidArgument},
		{"file", "file:/wt/one/.env", plugin.ErrFailedPrecondition},
		{"board", "file:/wt/one/a.go", plugin.ErrInvalidArgument},
	} {
		ref := plugin.SurfaceRef{Plugin: "reader", Surface: tt.surface, Target: tt.target}
		if _, _, err := e.m.WatchSurface(t.Context(), ref); !errors.Is(err, tt.want) {
			t.Errorf("%s %q: %v, want %v", tt.surface, tt.target, err, tt.want)
		}
	}
	// It draws the app's File tabs and has none of its own.
	for _, target := range []string{"", "file:/wt/one/a.go"} {
		ref := plugin.SurfaceRef{Plugin: "reader", Surface: "file", Target: target}
		if _, err := e.m.OpenPluginTab(t.Context(), ref, plugin.Placement{}); !errors.Is(err, plugin.ErrFailedPrecondition) || !strings.Contains(err.Error(), "no tab of its own") {
			t.Fatalf("a tab of its own for %q: %v", target, err)
		}
	}
}

func TestSharedPreferences(t *testing.T) {
	e := newReaderEnv(t, nil)
	set := func(v *plugin.SurfaceView, patch string, want error) {
		t.Helper()
		if _, err := e.m.SharedPreferences(v.Instance, v.PreferencesID, &patch); !errors.Is(err, want) {
			t.Fatalf("patch %.40s: %v, want %v", patch, err, want)
		}
	}
	read := func(v *plugin.SurfaceView, want string) {
		t.Helper()
		if got, err := e.m.SharedPreferences(v.Instance, v.PreferencesID, nil); err != nil || got != want {
			t.Fatalf("shared: %q, %v, want %q", got, err, want)
		}
	}
	a, _ := e.open("/wt/one/a.go", "s-1")
	b, _ := e.open("/wt/two/b.go", "")
	read(a, "")
	own := `{"line":3}`
	if _, err := e.m.PagePreferences(a.Instance, a.PreferencesID, &own); err != nil {
		t.Fatal(err)
	}
	// Two pages, each with its own member: neither write loses the other's.
	set(a, `{"wrap":true}`, nil)
	set(b, `{"split":"side","gone":1}`, nil)
	set(a, `{"gone":null}`, nil)
	read(a, `{"split":"side","wrap":true}`)
	read(b, `{"split":"side","wrap":true}`)
	if got, err := e.m.PagePreferences(a.Instance, a.PreferencesID, nil); err != nil || got != own {
		t.Fatalf("the page's own values: %q, %v", got, err)
	}
	if got, err := e.m.PagePreferences(b.Instance, b.PreferencesID, nil); err != nil || got != "" {
		t.Fatalf("another page's own values: %q, %v", got, err)
	}

	for _, bad := range []string{``, `null`, `[1]`, `"x"`, `{`} {
		set(a, bad, plugin.ErrInvalidArgument)
	}
	// The limit is on all members together, and a refused write changes nothing.
	set(a, `{"big":"`+strings.Repeat("x", 5000)+`"}`, nil)
	set(b, `{"more":"`+strings.Repeat("y", 5000)+`"}`, plugin.ErrInvalidArgument)
	set(a, `{"big":null}`, nil)
	read(b, `{"split":"side","wrap":true}`)
	// As long as the page and the window count it: no character is longer here than there.
	long := strings.Repeat("<\u2028", 2000)
	set(a, `{"`+long[:40]+`":"`+long+`"}`, nil)
	read(b, `{"`+strings.ReplaceAll(long[:40], "\u2028", `\u2028`)+`":"`+long+`","split":"side","wrap":true}`)
	set(a, `{"`+long[:40]+`":null}`, nil)
	for _, tt := range []struct {
		size int
		want error
	}{{8192, nil}, {8193, plugin.ErrInvalidArgument}} {
		rest := tt.size - len("{\"<\u2028\":\"\",\"split\":\"side\",\"wrap\":true}")
		set(a, `{"<`+"\u2028"+`":"`+strings.Repeat("x", rest)+`"}`, tt.want)
	}
	set(a, `{"<`+"\u2028"+`":null}`, nil)

	if _, err := e.m.SharedPreferences(a.Instance, b.PreferencesID, nil); !errors.Is(err, plugin.ErrFailedPrecondition) {
		t.Fatalf("another page's binding: %v", err)
	}
	set(a, `{"split":null,"wrap":null}`, nil)
	read(a, "")
	set(a, `{"wrap":true}`, nil)
	// Another preferenceVersion starts empty, as a page's own values do. The install is running
	// before the pages hear of it: until then a's watcher keeps the old page, which a new watcher of
	// that instance is shown first. The page to read is the one the new install binds.
	e.install(2)
	c := e.watch("/wt/one/a.go", "s-1").view("the new install's page", func(v *plugin.SurfaceView) bool {
		return v.Frontend != nil && v.PreferencesID != "" && v.PreferencesID != a.PreferencesID
	})
	read(c, "")
	set(a, `{"wrap":false}`, plugin.ErrFailedPrecondition)
}

// A file viewer is shown more files than its plugin's storage has room for.
func TestPreferencesOfManyFiles(t *testing.T) {
	e := newReaderEnv(t, nil)
	save := func(v *plugin.SurfaceView, state string) {
		t.Helper()
		if _, err := e.m.PagePreferences(v.Instance, v.PreferencesID, &state); err != nil {
			t.Fatal(err)
		}
	}
	saved := func(v *plugin.SurfaceView) string {
		t.Helper()
		got, err := e.m.PagePreferences(v.Instance, v.PreferencesID, nil)
		if err != nil {
			t.Fatal(err)
		}
		return got
	}
	w := e.watchRef(plugin.SurfaceRef{Plugin: "reader", Surface: "board"})
	board := w.view("board", func(v *plugin.SurfaceView) bool { return v.Frontend != nil })
	first, _ := e.open("/wt/one/first.go", "")
	second, _ := e.open("/wt/one/second.go", "")
	save(board, `"pins"`)
	shared := `{"wrap":true}`
	if _, err := e.m.SharedPreferences(first.Instance, first.PreferencesID, &shared); err != nil {
		t.Fatal(err)
	}
	save(first, `1`)
	save(second, `2`)
	// A record that no page wrote.
	file := filepath.Join(e.opts.DataDir, "reader", ".cf-view")
	foreign := `"kept"`
	if err := pagestorage.SetLatest(file, "foreign", &foreign, nil, "test", e.opts.Log); err != nil {
		t.Fatal(err)
	}
	big := `"` + strings.Repeat("<", 8190) + `"`
	var last *plugin.SurfaceView
	for i := range 40 {
		last, _ = e.open(fmt.Sprintf("/wt/one/%d.go", i), "")
		save(last, big)
		if i == 10 {
			save(second, `2`)
		}
	}
	if got := saved(first); got != "" {
		t.Fatalf("the first file's value is still there: %s", got)
	}
	if saved(second) != "2" || saved(last) != big || saved(board) != `"pins"` {
		t.Fatal("dropped a later value, or the board's")
	}
	if got, err := e.m.SharedPreferences(last.Instance, last.PreferencesID, nil); err != nil || got != shared {
		t.Fatalf("what the files share: %q, %v", got, err)
	}
	all, err := pagestorage.Read(file, e.opts.Log)
	if err != nil || string(all["foreign"]) != foreign {
		t.Fatalf("dropped a record that is no page's: %v", err)
	}
}
