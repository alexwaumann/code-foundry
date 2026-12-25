package filegrant

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
	core "github.com/alexwaumann/code-foundry/internal/layout"
	layoutstore "github.com/alexwaumann/code-foundry/internal/store/layout"
	"github.com/alexwaumann/code-foundry/internal/store/layout/layouttest"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/settings"
	"github.com/alexwaumann/code-foundry/pluginsdk"
	"github.com/alexwaumann/code-foundry/pluginsdk/unstable/hostkit"
)

const (
	files = "plugin.files.view"
	other = "plugin.notes.view"
)

// env is a store over a fake layout, settings and plugins, in a home where a name that starts
// with a dot is one that pages may not read, and "never" one that nobody may show.
type env struct {
	t      *testing.T
	home   string
	bus    *bus.Bus
	layout *layouttest.Fake
	s      *Store

	mu      sync.Mutex
	set     *settings.Snapshot
	plugins map[string]plugin.Plugin
}

func newEnv(t *testing.T) *env {
	t.Helper()
	home, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	e := &env{t: t, home: home, bus: bus.New(), plugins: map[string]plugin.Plugin{
		"files": {Name: "files", Enabled: true, Dir: "/p/files", Manifest: pluginsdk.Manifest{Version: "1.0.0"}},
		"notes": {Name: "notes", Enabled: true, Dir: "/p/notes", Manifest: pluginsdk.Manifest{Version: "1.0.0"}},
	}}
	e.set = &settings.Snapshot{Revision: 1, Settings: settings.Settings{Plugins: settings.Plugins{Views: map[string]string{hostkit.ViewFile: files}}}}
	e.layout = layouttest.New(e.bus)
	e.s = New(Options{
		Home: home, Layout: e.layout, Bus: e.bus,
		Settings: func() *settings.Snapshot { e.mu.Lock(); defer e.mu.Unlock(); return e.set },
		Plugin: func(name string) (plugin.Plugin, bool) {
			e.mu.Lock()
			defer e.mu.Unlock()
			p, ok := e.plugins[name]
			return p, ok
		},
		Refused: func(p string) bool {
			return strings.HasPrefix(filepath.Base(p), ".") || strings.HasPrefix(filepath.Base(p), "never")
		},
		Showable: func(p string) bool {
			fi, err := os.Stat(p)
			return err == nil && !fi.IsDir() && !strings.HasPrefix(filepath.Base(p), "never")
		},
	})
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	go e.s.Run(ctx)
	return e
}

func (e *env) write(name string) string {
	e.t.Helper()
	p := filepath.Join(e.home, name)
	if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
		e.t.Fatal(err)
	}
	if err := os.WriteFile(p, []byte("token=x\n"), 0o600); err != nil {
		e.t.Fatal(err)
	}
	return p
}

// open opens a File tab of path, as the window does, and returns its id.
func (e *env) open(path string) string {
	e.t.Helper()
	c, err := e.layout.Apply(context.Background(), &core.OpenSurface{Tab: &core.Tab{Kind: "file", Params: map[string]string{"path": path}}, Focus: true}, layoutstore.ApplyOptions{})
	if err != nil {
		e.t.Fatal(err)
	}
	return c.Result.Tab
}

func (e *env) apply(op core.Op) {
	e.t.Helper()
	if _, err := e.layout.Apply(context.Background(), op, layoutstore.ApplyOptions{}); err != nil {
		e.t.Fatal(err)
	}
}

func (e *env) setView(kind string) {
	e.mu.Lock()
	e.set = &settings.Snapshot{Revision: e.set.Revision + 1, Settings: settings.Settings{Plugins: settings.Plugins{Views: map[string]string{hostkit.ViewFile: kind}}}}
	snap := e.set
	e.mu.Unlock()
	bus.Publish(e.bus, settings.Changed{Snapshot: snap})
}

func (e *env) setPlugin(p plugin.Plugin) {
	e.mu.Lock()
	e.plugins[p.Name] = p
	e.mu.Unlock()
	bus.Publish[plugin.Event](e.bus, plugin.Changed{Plugin: p})
}

// held reports whether the store still keeps a grant for tab.
func (e *env) held(tab string) bool {
	e.s.mu.Lock()
	defer e.s.mu.Unlock()
	return e.s.byTab[tab] != nil
}

// gone waits until Run has ended the grant of tab, which an event ends after the change.
func (e *env) gone(tab string) {
	e.t.Helper()
	for deadline := time.Now().Add(5 * time.Second); e.held(tab); {
		if time.Now().After(deadline) {
			e.t.Fatalf("the grant of %s did not end", tab)
		}
		time.Sleep(time.Millisecond)
	}
}

func TestShowGrantsThatTabAlone(t *testing.T) {
	e := newEnv(t)
	npmrc, notes := e.write(".npmrc"), e.write("notes.txt")
	tab := e.open(npmrc)
	if err := e.s.Show(tab, npmrc); err != nil {
		t.Fatal(err)
	}
	// The same file in a tab of another space.
	e.apply(&core.NewSpace{Name: "Two", Switch: true})
	second := e.open(npmrc)
	if second == tab {
		t.Fatal("no second tab")
	}
	link := filepath.Join(e.home, "npmrc-link")
	if err := os.Symlink(npmrc, link); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name            string
		tab, kind, path string
		want            bool
	}{
		{"its view in its tab", tab, files, npmrc, true},
		{"by a link to it", tab, files, link, true},
		{"another view in its tab", tab, other, npmrc, false},
		{"its view in another tab of the file", second, files, npmrc, false},
		{"another file", tab, files, notes, false},
		{"its folder", tab, files, e.home, false},
		{"no tab", "", files, npmrc, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := e.s.Grant(tc.tab, tc.kind, tc.path) != nil; got != tc.want {
				t.Errorf("Grant(%s, %s, %s) = %v, want %v", tc.tab, tc.kind, tc.path, got, tc.want)
			}
		})
	}
}

func TestShowRefuses(t *testing.T) {
	e := newEnv(t)
	npmrc, never := e.write(".npmrc"), e.write("never.key")
	tab, neverTab := e.open(npmrc), e.open(never)
	diff, err := e.layout.Apply(context.Background(), &core.OpenSurface{Tab: &core.Tab{Kind: "diff", Params: map[string]string{"project": "p", "worktree": "/w"}}}, layoutstore.ApplyOptions{})
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name, tab, file string
		want            error
	}{
		{"no such tab", "t-404", npmrc, ErrNotFound},
		{"a tab that is no File tab", diff.Result.Tab, npmrc, ErrNotFound},
		{"a tab that shows another file now", tab, never, ErrNotFound},
		{"a file that nobody may show", neverTab, never, ErrNotShowable},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if err := e.s.Show(tc.tab, tc.file); !errors.Is(err, tc.want) {
				t.Errorf("Show = %v, want %v", err, tc.want)
			}
			if e.held(tc.tab) {
				t.Error("it granted the file")
			}
		})
	}
}

// TestNothingToGrant: a file that pages read, and a view that is the app's own or a plugin
// that is off, need no grant, and get none.
func TestNothingToGrant(t *testing.T) {
	for _, tc := range []struct {
		name  string
		setup func(e *env)
		file  string
	}{
		{"a file that pages read", nil, "notes.txt"},
		{"the app's own view", func(e *env) { e.setView("") }, ".npmrc"},
		{"a view whose plugin is off", func(e *env) {
			e.setPlugin(plugin.Plugin{Name: "files", Dir: "/p/files", Manifest: pluginsdk.Manifest{Version: "1.0.0"}})
		}, ".npmrc"},
		{"a view whose plugin is gone", func(e *env) { e.mu.Lock(); delete(e.plugins, "files"); e.mu.Unlock() }, ".npmrc"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			e := newEnv(t)
			if tc.setup != nil {
				tc.setup(e)
			}
			p := e.write(tc.file)
			tab := e.open(p)
			if err := e.s.Show(tab, p); err != nil {
				t.Fatal(err)
			}
			if e.held(tab) {
				t.Error("it granted the file")
			}
		})
	}
}

// TestGrantEnds: whatever ends a grant ends it for good. Putting things back as they were shows
// nothing again.
func TestGrantEnds(t *testing.T) {
	for _, tc := range []struct {
		name         string
		change, back func(e *env, tab, file string)
	}{
		{"the tab closes", func(e *env, tab, _ string) { e.apply(&core.CloseTab{Tab: tab}) }, nil},
		{"the tab goes to another file",
			func(e *env, tab, _ string) {
				e.apply(&core.SetTabParams{Tab: tab, Params: map[string]string{"path": e.write(".pypirc")}})
			},
			func(e *env, tab, file string) {
				e.apply(&core.SetTabParams{Tab: tab, Params: map[string]string{"path": file}})
			}},
		{"another view draws File tabs", func(e *env, _, _ string) { e.setView(other) }, func(e *env, _, _ string) { e.setView(files) }},
		{"the app's own view draws them", func(e *env, _, _ string) { e.setView("") }, func(e *env, _, _ string) { e.setView(files) }},
		{"the plugin is turned off",
			func(e *env, _, _ string) {
				e.setPlugin(plugin.Plugin{Name: "files", Dir: "/p/files", Manifest: pluginsdk.Manifest{Version: "1.0.0"}})
			},
			func(e *env, _, _ string) {
				e.setPlugin(plugin.Plugin{Name: "files", Enabled: true, Dir: "/p/files", Manifest: pluginsdk.Manifest{Version: "1.0.0"}})
			}},
		{"the plugin is updated", func(e *env, _, _ string) {
			e.setPlugin(plugin.Plugin{Name: "files", Enabled: true, Dir: "/p/files", Manifest: pluginsdk.Manifest{Version: "1.1.0"}})
		}, nil},
		{"the plugin is removed", func(e *env, _, _ string) {
			e.mu.Lock()
			delete(e.plugins, "files")
			e.mu.Unlock()
			bus.Publish[plugin.Event](e.bus, plugin.Removed{Name: "files"})
		}, nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			e := newEnv(t)
			npmrc := e.write(".npmrc")
			tab := e.open(npmrc)
			if err := e.s.Show(tab, npmrc); err != nil {
				t.Fatal(err)
			}
			g := e.s.Grant(tab, files, npmrc)
			if g == nil {
				t.Fatal("not granted")
			}
			tc.change(e, tab, npmrc)
			e.gone(tab)
			if g.Covers(npmrc) {
				t.Error("the ended grant still covers the file")
			}
			if tc.back != nil {
				tc.back(e, tab, npmrc)
			}
			if e.s.Grant(tab, files, npmrc) != nil {
				t.Error("the grant came back")
			}
		})
	}
}

// TestCovers: a grant is for the file that the user showed, by identity: a link put in its place
// gets nothing, and a file saved anew in its place is still it.
func TestCovers(t *testing.T) {
	e := newEnv(t)
	npmrc, ssh := e.write(".npmrc"), e.write(".ssh/id_ed25519")
	tab := e.open(npmrc)
	if err := e.s.Show(tab, npmrc); err != nil {
		t.Fatal(err)
	}
	g := e.s.Grant(tab, files, npmrc)
	if g == nil {
		t.Fatal("not granted")
	}
	// Saved anew, as an editor and file.write save: another file at the name.
	tmp := e.write("npmrc.tmp")
	if err := os.Rename(tmp, npmrc); err != nil {
		t.Fatal(err)
	}
	if !g.Covers(npmrc) {
		t.Fatal("a file saved anew at the name is not covered")
	}
	for _, tc := range []struct {
		name  string
		swap  func()
		asked string
	}{
		{"a link to a key in its place", func() { replace(t, npmrc, func() error { return os.Symlink(ssh, npmrc) }) }, npmrc},
		{"a hard link to a key in its place", func() { replace(t, npmrc, func() error { return os.Link(ssh, npmrc) }) }, npmrc},
		{"a second name for it", func() {
			replace(t, npmrc, func() error { return os.WriteFile(npmrc, []byte("x"), 0o600) })
			if err := os.Link(npmrc, filepath.Join(e.home, "second")); err != nil {
				t.Fatal(err)
			}
		}, npmrc},
		{"nothing there", func() { replace(t, npmrc, func() error { return nil }) }, npmrc},
		{"the key itself", func() { replace(t, npmrc, func() error { return os.WriteFile(npmrc, []byte("x"), 0o600) }) }, ssh},
	} {
		t.Run(tc.name, func(t *testing.T) {
			tc.swap()
			if g.Covers(tc.asked) {
				t.Errorf("Covers(%s) after %s", tc.asked, tc.name)
			}
		})
	}
}

// replace removes what is at p and puts make's in its place.
func replace(t *testing.T, p string, make func() error) {
	t.Helper()
	_ = os.Remove(filepath.Join(filepath.Dir(p), "second"))
	if err := os.Remove(p); err != nil && !os.IsNotExist(err) {
		t.Fatal(err)
	}
	if err := make(); err != nil {
		t.Fatal(err)
	}
}

// TestOpenedBeforeItIsPublished: a grant made in the commit that opens the tab
// (ApplyOptions.Committed) outlives the events of the layout from before it.
func TestOpenedBeforeItIsPublished(t *testing.T) {
	e := newEnv(t)
	npmrc, pypirc := e.write(".npmrc"), e.write(".pypirc")
	before := e.layout.Snapshot()
	opened := func(path string) string {
		c, err := e.layout.Apply(context.Background(), &core.OpenSurface{Tab: &core.Tab{Kind: "file", Params: map[string]string{"path": path}}, Focus: true},
			layoutstore.ApplyOptions{Committed: func(next *core.State, rev uint64, res core.Result) {
				if err := e.s.ShowIn(next, rev, res.Tab); err != nil {
					t.Error(err)
				}
			}})
		if err != nil {
			t.Fatal(err)
		}
		return c.Result.Tab
	}
	tab, last := opened(npmrc), opened(pypirc)
	// An event of the layout from before both tabs, which Run hears late, and then one that
	// ends the second: once that is heard, so is the first.
	bus.Publish(e.bus, layoutstore.Event{Rev: before.Rev, State: before.State})
	e.apply(&core.CloseTab{Tab: last})
	e.gone(last)
	if e.s.Grant(tab, files, npmrc) == nil {
		t.Error("an event from before the tab ended its grant")
	}
}
