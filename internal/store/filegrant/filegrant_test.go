package filegrant

import (
	"context"
	"errors"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
	core "github.com/alexwaumann/code-foundry/internal/layout"
	"github.com/alexwaumann/code-foundry/internal/paths"
	"github.com/alexwaumann/code-foundry/internal/preview"
	layoutstore "github.com/alexwaumann/code-foundry/internal/store/layout"
	"github.com/alexwaumann/code-foundry/internal/store/layout/layouttest"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/settings"
	"github.com/alexwaumann/code-foundry/pluginsdk"
	"github.com/alexwaumann/code-foundry/pluginsdk/unstable/hostkit"
)

const (
	files   = "plugin.files.view"
	other   = "plugin.notes.view"
	builtIn = "plugin.viewer.view"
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
	lapsed  []string
	// every is how often the store looks at the names (Options.Every): an hour, as a test looks itself
	// (Store.lapse), unless it says otherwise.
	every time.Duration
	// refused, showable and place are Options.Refused, Showable and ShowablePlace, unless a setup
	// gives its own: by the names, as said above.
	refused, showable, place func(string) bool
}

// viewPlugin is a plugin whose surface view can draw File tabs, on and running.
func viewPlugin(name string) plugin.Plugin {
	return plugin.Plugin{Name: name, Enabled: true, State: plugin.StateRunning, Dir: "/p/" + name, Manifest: pluginsdk.Manifest{Version: "1.0.0",
		Surfaces: []pluginsdk.SurfaceSpec{{ID: "view", Provides: hostkit.ViewFile, Scope: pluginsdk.ScopeFile}}}}
}

// withBuiltIn gives File tabs a built-in view, the surface view of the plugin viewer.
func withBuiltIn(e *env) {
	p := viewPlugin("viewer")
	p.BuiltIn = map[string]string{"view": hostkit.ViewFile}
	e.plugins["viewer"] = p
}

func newEnv(t *testing.T, setup ...func(*env)) *env {
	t.Helper()
	home, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	e := &env{t: t, home: home, bus: bus.New(), plugins: map[string]plugin.Plugin{"files": viewPlugin("files"), "notes": viewPlugin("notes")}, every: time.Hour}
	e.set = &settings.Snapshot{Revision: 1, Settings: settings.Settings{Plugins: settings.Plugins{Views: map[string]string{hostkit.ViewFile: files}}}}
	for _, f := range setup {
		f(e)
	}
	e.layout = layouttest.New(e.bus)
	e.s = New(Options{
		Home: home, Layout: e.layout, Bus: e.bus,
		Settings: func() *settings.Snapshot { e.mu.Lock(); defer e.mu.Unlock(); return e.set },
		Plugins: func() *plugin.Snapshot {
			e.mu.Lock()
			defer e.mu.Unlock()
			snap := &plugin.Snapshot{}
			for _, name := range slices.Sorted(maps.Keys(e.plugins)) {
				snap.Plugins = append(snap.Plugins, e.plugins[name])
			}
			return snap
		},
		Refused: orFake(e.refused, func(p string) bool {
			return strings.HasPrefix(filepath.Base(p), ".") || strings.HasPrefix(filepath.Base(p), "never")
		}),
		Showable: orFake(e.showable, func(p string) bool {
			fi, err := os.Stat(p)
			return err == nil && !fi.IsDir() && !strings.HasPrefix(filepath.Base(p), "never")
		}),
		ShowablePlace: orFake(e.place, func(p string) bool { return !strings.HasPrefix(filepath.Base(p), "never") }),
		Lapsed:        func(tab string) { e.mu.Lock(); defer e.mu.Unlock(); e.lapsed = append(e.lapsed, tab) },
		Every:         e.every,
	})
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	e.s.Start(ctx)
	return e
}

// orFake is f, or fake when a setup gave none.
func orFake(f, fake func(string) bool) func(string) bool {
	if f != nil {
		return f
	}
	return fake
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

// change changes the plugin called name, as the plugin store tells it.
func (e *env) change(name string, f func(*plugin.Plugin)) {
	e.mu.Lock()
	p := e.plugins[name]
	e.mu.Unlock()
	f(&p)
	e.setPlugin(p)
}

func (e *env) remove(name string) {
	e.mu.Lock()
	delete(e.plugins, name)
	e.mu.Unlock()
	bus.Publish[plugin.Event](e.bus, plugin.Removed{Name: name})
}

// held reports whether the store still keeps a grant for tab.
func (e *env) held(tab string) bool {
	e.s.mu.Lock()
	defer e.s.mu.Unlock()
	return e.s.byTab[tab] != nil
}

// gone waits until the store has ended the grant of tab, which an event ends after the change.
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

// TestShowWhereNothingIsYet: the tab of a file that is not there yet offers Show, which says so
// and grants nothing, and shows the file once it is there. Where nobody may show a file, Show
// says that, whatever is there.
func TestShowWhereNothingIsYet(t *testing.T) {
	e := newEnv(t)
	later, never := filepath.Join(e.home, ".later"), filepath.Join(e.home, "never.later")
	tab, neverTab := e.open(later), e.open(never)
	if err := e.s.Show(neverTab, never); !errors.Is(err, ErrNotShowable) {
		t.Errorf("Show where nobody may show a file = %v, want %v", err, ErrNotShowable)
	}
	if err := e.s.Show(tab, later); !errors.Is(err, ErrNoFile) || e.held(tab) {
		t.Fatalf("Show of nothing = %v, held %v; want %v and no grant", err, e.held(tab), ErrNoFile)
	}
	e.write(".later")
	if err := e.s.Show(tab, later); err != nil || !e.held(tab) {
		t.Fatalf("Show once it is there = %v, held %v", err, e.held(tab))
	}
	// A folder there is no file that Show takes.
	folder := filepath.Join(e.home, ".keys")
	if err := os.Mkdir(folder, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := e.s.Show(e.open(folder), folder); !errors.Is(err, ErrNotShowable) {
		t.Errorf("Show of a folder = %v, want %v", err, ErrNotShowable)
	}
}

// TestShowByTheFloor is Show by the daemon's own rules (preview.Floor): a place where nobody may
// show a file is refused whether or not anything is there, one where the user may is told that
// nothing is there yet, and a file shown there once it is gets nothing at the read once a link or
// a second name for another file takes its place.
func TestShowByTheFloor(t *testing.T) {
	var cf paths.Paths
	e := newEnv(t, func(e *env) {
		cf = paths.New(filepath.Join(e.home, ".code-foundry"))
		floor := preview.NewFloor(e.home, cf)
		e.refused, e.showable, e.place = func(string) bool { return true }, floor.Showable, floor.ShowablePlace
	})
	token := filepath.Join(cf.Home(), "daemon.token")
	if err := os.MkdirAll(cf.Home(), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(token, []byte("secret\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	later := filepath.Join(e.home, "db-later")
	if err := os.Symlink(filepath.Join(cf.Home(), "later.db"), later); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct{ name, file string }{
		{"Code Foundry's own data, with nothing there", filepath.Join(cf.Home(), "later.toml")},
		{"a link to nothing yet in it", later},
		{"its token", token},
	} {
		t.Run(tc.name, func(t *testing.T) {
			tab := e.open(tc.file)
			if err := e.s.Show(tab, tc.file); !errors.Is(err, ErrNotShowable) || e.held(tab) {
				t.Errorf("Show = %v, held %v; want %v and no grant", err, e.held(tab), ErrNotShowable)
			}
		})
	}
	instructions := filepath.Join(cf.Workspaces(), "ws-1", "CLAUDE.md")
	tab := e.open(instructions)
	if err := e.s.Show(tab, instructions); !errors.Is(err, ErrNoFile) || e.held(tab) {
		t.Fatalf("Show of a workspace's instructions that are not there yet = %v, held %v; want %v", err, e.held(tab), ErrNoFile)
	}
	if err := os.MkdirAll(filepath.Dir(instructions), 0o700); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name string
		swap func() error
	}{
		{"a link to the token in its place", func() error { return os.Symlink(token, instructions) }},
		{"a hard link to the token in its place", func() error { return os.Link(token, instructions) }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			replace(t, instructions, func() error { return os.WriteFile(instructions, []byte("# notes\n"), 0o600) })
			if err := e.s.Show(tab, instructions); err != nil {
				t.Fatal(err)
			}
			g := e.s.Grant(tab, files, instructions)
			if g == nil {
				t.Fatal("not granted once it is there")
			}
			replace(t, instructions, tc.swap)
			if g.Covers(instructions) || e.s.Grant(tab, files, instructions) != nil {
				t.Errorf("read under the grant after %s", tc.name)
			}
		})
	}
}

// TestNothingToGrant: a file that pages read, and a File tab that no surface draws, need no grant,
// and get none. These plugins have no built-in, so nothing draws File tabs for a plugin that
// cannot.
func TestNothingToGrant(t *testing.T) {
	for _, tc := range []struct {
		name  string
		setup func(e *env)
		file  string
	}{
		{"a file that pages read", nil, "notes.txt"},
		{"no view chosen", func(e *env) { e.setView("") }, ".npmrc"},
		{"a view whose plugin is off", func(e *env) { e.change("files", func(p *plugin.Plugin) { p.Enabled = false }) }, ".npmrc"},
		{"a view whose plugin failed", func(e *env) { e.change("files", func(p *plugin.Plugin) { p.State = plugin.StateFailed }) }, ".npmrc"},
		{"a view whose plugin is gone", func(e *env) { e.remove("files") }, ".npmrc"},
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

// viewChanges are what takes File tabs from the view files, and what puts things back as they were.
var viewChanges = []struct {
	name         string
	change, back func(e *env)
}{
	{"another view is chosen", func(e *env) { e.setView(other) }, func(e *env) { e.setView(files) }},
	{"none is chosen", func(e *env) { e.setView("") }, func(e *env) { e.setView(files) }},
	{"the plugin is turned off",
		func(e *env) {
			e.change("files", func(p *plugin.Plugin) { p.Enabled, p.State = false, plugin.StateDisabled })
		},
		func(e *env) {
			e.change("files", func(p *plugin.Plugin) { p.Enabled, p.State = true, plugin.StateRunning })
		}},
	{"the plugin is updated", func(e *env) { e.change("files", func(p *plugin.Plugin) { p.Manifest.Version = "1.1.0" }) }, nil},
	{"the plugin is removed", func(e *env) { e.remove("files") }, func(e *env) { e.setPlugin(viewPlugin("files")) }},
}

// TestGrantEnds: whatever ends a grant ends it for good. Putting things back as they were shows
// nothing again.
func TestGrantEnds(t *testing.T) {
	cases := []struct {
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
	}
	// With no built-in to read on, so does a view that no longer draws File tabs.
	for _, c := range viewChanges {
		var back func(e *env, tab, file string)
		if c.back != nil {
			back = func(e *env, _, _ string) { c.back(e) }
		}
		cases = append(cases, struct {
			name         string
			change, back func(e *env, tab, file string)
		}{c.name, func(e *env, _, _ string) { c.change(e) }, back})
	}
	for _, tc := range cases {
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

// TestTheBuiltInKeepsAShownFile: the built-in view of File tabs reads what the user showed in its
// tab to the view that it stands in for, or that the user stopped choosing. That view does not,
// once it draws again: what the built-in was shown is its alone.
func TestTheBuiltInKeepsAShownFile(t *testing.T) {
	for _, tc := range viewChanges {
		t.Run(tc.name, func(t *testing.T) {
			e := newEnv(t, withBuiltIn)
			npmrc := e.write(".npmrc")
			tab := e.open(npmrc)
			if err := e.s.Show(tab, npmrc); err != nil {
				t.Fatal(err)
			}
			view, own := e.s.Grant(tab, files, npmrc), e.s.Grant(tab, builtIn, npmrc)
			if view == nil || own == nil {
				t.Fatalf("granted %v to the view and %v to the built-in", view, own)
			}
			tc.change(e)
			// Before the store has the event, as after.
			if e.s.Grant(tab, files, npmrc) != nil || view.Covers(npmrc) {
				t.Error("the view still reads the file")
			}
			if g := e.s.Grant(tab, builtIn, npmrc); g != own || !own.Covers(npmrc) {
				t.Errorf("the built-in reads %v", g)
			}
			if tc.back != nil {
				tc.back(e)
			}
			for _, kind := range []string{files, other} {
				if e.s.Grant(tab, kind, npmrc) != nil {
					t.Errorf("%s reads what the built-in was shown", kind)
				}
			}
			if e.s.Grant(tab, builtIn, npmrc) == nil {
				t.Error("the built-in no longer reads it")
			}
			// Shown again, to the view that draws the tab.
			if err := e.s.Show(tab, npmrc); err != nil {
				t.Fatal(err)
			}
			if e.s.Grant(tab, files, npmrc) == nil {
				t.Error("shown again, the view does not read it")
			}
		})
	}
}

// TestTheBuiltInStandsIn: while the chosen plugin cannot draw File tabs, the built-in does. What the
// user shows then is the built-in's; what they showed the plugin before is still the plugin's.
func TestTheBuiltInStandsIn(t *testing.T) {
	down := func(e *env) { e.change("files", func(p *plugin.Plugin) { p.State = plugin.StateFailed }) }
	up := func(e *env) { e.change("files", func(p *plugin.Plugin) { p.State = plugin.StateRunning }) }
	t.Run("shown while the plugin is down", func(t *testing.T) {
		e := newEnv(t, withBuiltIn)
		down(e)
		npmrc := e.write(".npmrc")
		tab := e.open(npmrc)
		if err := e.s.Show(tab, npmrc); err != nil {
			t.Fatal(err)
		}
		if e.s.Grant(tab, builtIn, npmrc) == nil {
			t.Fatal("the built-in does not read it")
		}
		up(e)
		if e.s.Grant(tab, files, npmrc) != nil {
			t.Error("the plugin reads what the built-in was shown")
		}
	})
	t.Run("shown before the plugin went down", func(t *testing.T) {
		e := newEnv(t, withBuiltIn)
		npmrc := e.write(".npmrc")
		tab := e.open(npmrc)
		if err := e.s.Show(tab, npmrc); err != nil {
			t.Fatal(err)
		}
		view := e.s.Grant(tab, files, npmrc)
		down(e)
		// The window opens the file again from its own controls while the built-in draws it.
		if err := e.s.Show(tab, npmrc); err != nil {
			t.Fatal(err)
		}
		if e.s.Grant(tab, builtIn, npmrc) == nil {
			t.Error("the built-in does not read it")
		}
		up(e)
		if g := e.s.Grant(tab, files, npmrc); g == nil || g != view {
			t.Errorf("the plugin reads %v, not its own grant", g)
		}
	})
}

// TestAFileTheViewIsNotFor: a view chosen for some files only does not draw the others, so what the
// user shows in their tabs is the built-in's, which draws them.
func TestAFileTheViewIsNotFor(t *testing.T) {
	e := newEnv(t, withBuiltIn)
	e.change("files", func(p *plugin.Plugin) { p.Manifest.Surfaces[0].Files = []string{"*.csv"} })
	npmrc, csv := e.write(".npmrc"), e.write(".data.csv")
	npmrcTab, csvTab := e.open(npmrc), e.open(csv)
	for _, f := range []struct{ tab, path string }{{npmrcTab, npmrc}, {csvTab, csv}} {
		if err := e.s.Show(f.tab, f.path); err != nil {
			t.Fatal(err)
		}
	}
	if e.s.Grant(npmrcTab, files, npmrc) != nil || e.s.Grant(npmrcTab, builtIn, npmrc) == nil {
		t.Error("the view reads a file it is not for, or the built-in that draws it does not")
	}
	if e.s.Grant(csvTab, files, csv) == nil {
		t.Error("the view does not read a file it is for")
	}
}

// TestTheBuiltInsOwn: what the user showed the built-in, as the view chosen, is its own: a plugin
// chosen later asks again.
func TestTheBuiltInsOwn(t *testing.T) {
	e := newEnv(t, withBuiltIn)
	e.setView("")
	npmrc := e.write(".npmrc")
	tab := e.open(npmrc)
	if err := e.s.Show(tab, npmrc); err != nil {
		t.Fatal(err)
	}
	if e.s.Grant(tab, builtIn, npmrc) == nil {
		t.Fatal("the built-in does not read it")
	}
	e.setView(files)
	if e.s.Grant(tab, files, npmrc) != nil {
		t.Error("the plugin chosen next reads it")
	}
	if e.s.Grant(tab, builtIn, npmrc) == nil {
		t.Error("the built-in no longer reads it")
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
	// An event of the layout from before both tabs, which the store hears late, and then one that
	// ends the second: once that is heard, so is the first.
	bus.Publish(e.bus, layoutstore.Event{Rev: before.Rev, State: before.State})
	e.apply(&core.CloseTab{Tab: last})
	e.gone(last)
	if e.s.Grant(tab, files, npmrc) == nil {
		t.Error("an event from before the tab ended its grant")
	}
}

// TestALinkInItsPlace: once something else is at the shown file's name, the grant of a tab on
// screen ends, and the store says so, so that the view asks the user again without having to open
// again. A file saved anew is still the file, and a name with nothing at it is one being saved.
func TestALinkInItsPlace(t *testing.T) {
	for _, tc := range []struct {
		name  string
		swap  func(e *env, npmrc, key string)
		lapse bool
	}{
		{"saved anew", func(e *env, npmrc, _ string) {
			if err := os.Rename(e.write("npmrc.tmp"), npmrc); err != nil {
				t.Fatal(err)
			}
		}, false},
		{"nothing there", func(_ *env, npmrc, _ string) { replace(t, npmrc, func() error { return nil }) }, false},
		{"a link to a key", func(_ *env, npmrc, key string) { replace(t, npmrc, func() error { return os.Symlink(key, npmrc) }) }, true},
		{"a hard link to a key", func(_ *env, npmrc, key string) { replace(t, npmrc, func() error { return os.Link(key, npmrc) }) }, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			e := newEnv(t, withBuiltIn)
			npmrc, key := e.write(".npmrc"), e.write(".ssh/id_ed25519")
			tab := e.open(npmrc)
			if err := e.s.Show(tab, npmrc); err != nil {
				t.Fatal(err)
			}
			t.Cleanup(e.s.Watch(tab))
			tc.swap(e, npmrc, key)
			e.s.lapse()
			e.mu.Lock()
			told := slices.Clone(e.lapsed)
			e.mu.Unlock()
			if got := !e.held(tab); got != tc.lapse || slices.Equal(told, []string{tab}) != tc.lapse {
				t.Errorf("ended %v and told %q, want %v", got, told, tc.lapse)
			}
		})
	}
}

// TestItLooksAtTheNames: the store looks at the names of the shown files by itself, only while their
// tabs are on screen: one off screen is checked when it opens its view again.
func TestItLooksAtTheNames(t *testing.T) {
	e := newEnv(t, func(e *env) { e.every = time.Millisecond })
	npmrc, key := e.write(".npmrc"), e.write(".ssh/id_ed25519")
	tab := e.open(npmrc)
	if err := e.s.Show(tab, npmrc); err != nil {
		t.Fatal(err)
	}
	replace(t, npmrc, func() error { return os.Symlink(key, npmrc) })
	time.Sleep(50 * time.Millisecond)
	if !e.held(tab) {
		t.Fatal("a tab off screen lapsed")
	}
	stop := e.s.Watch(tab)
	e.gone(tab)
	stop()
	if e.s.onScreen() {
		t.Error("a tab is on screen after its view went")
	}
}
