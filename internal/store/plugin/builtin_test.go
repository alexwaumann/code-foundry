package plugin_test

import (
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/alexwaumann/code-foundry/internal/store/layout/layouttest"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/plugins"
	"github.com/alexwaumann/code-foundry/pluginsdk"
	"github.com/alexwaumann/code-foundry/pluginsdk/unstable/hostkit"
)

// viewsCatalog is a catalog with one package, views, whose surface detail can draw a pull request.
func viewsCatalog(t *testing.T, exec ...string) fstest.MapFS {
	t.Helper()
	mf := pluginsdk.Manifest{Name: "views", DisplayName: "Views", Protocol: pluginsdk.ProtocolVersion, Version: "1.0.0", Exec: exec,
		Surfaces: []pluginsdk.SurfaceSpec{
			{ID: "detail", Title: "Detail", Entry: "ui/index.html", Scope: "pr", Provides: "pr"},
			{ID: "board", Title: "Board", Entry: "ui/index.html", Scope: "global"},
			{ID: "table", Title: "Table", Entry: "ui/index.html", Scope: "file", Provides: "file", Files: []string{"*.csv"}},
			{ID: "file", Title: "File", Entry: "ui/index.html", Scope: "file", Provides: "file", Gallery: true},
			{ID: "images", Title: "Images", Entry: "ui/index.html", Scope: "file", Provides: "file"},
		}}
	data, err := json.Marshal(mf)
	if err != nil {
		t.Fatal(err)
	}
	return fstest.MapFS{
		"bundled/views/plugin.json":   {Data: data},
		"bundled/views/ui/index.html": {Data: []byte("views")},
	}
}

var prView = map[string]plugin.BuiltIn{"pr": {Package: "views", Surface: "detail"}}

func builtInEnv(t *testing.T) *env {
	t.Helper()
	home, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	return newEnv(t, func(o *plugin.Options) { o.Home = home; o.Bundled = viewsCatalog(t); o.BuiltIns = prView })
}

// A built-in runs from the start, with no consent asked, and says which view each surface is the
// built-in of.
func TestBuiltInIsOnWithoutConsent(t *testing.T) {
	e := builtInEnv(t)
	m := e.start()
	p := e.waitState("views", plugin.StateRunning)
	if !p.Enabled || p.NeedsConsent || p.Consent != "" || len(p.BuiltIn) != 1 || p.BuiltIn["detail"] != "pr" {
		t.Fatalf("built-in %+v", p)
	}
	res, err := m.Enable(t.Context(), "views", false)
	if err != nil || res.NeedsConsent || !res.Plugin.Enabled {
		t.Fatalf("enable asks nothing: %+v %v", res, err)
	}
}

// A built-in's surface has no show command, since the app's command for its view opens it; the
// package's other surfaces keep theirs, and a package that is not a built-in has one for each.
func TestBuiltInSurfaceHasNoShowCommand(t *testing.T) {
	for name, c := range map[string]struct {
		views        map[string]plugin.BuiltIn
		detail, list bool
	}{
		"built-in":     {prView, false, true},
		"not built-in": {map[string]plugin.BuiltIn{}, true, true},
	} {
		t.Run(name, func(t *testing.T) {
			e := builtInEnv(t)
			e.opts.BuiltIns = c.views
			e.start()
			if len(c.views) == 0 {
				if _, err := e.m.Enable(t.Context(), "views", true); err != nil {
					t.Fatal(err)
				}
			}
			e.waitState("views", plugin.StateRunning)
			if _, ok := e.reg.Get(plugin.ShowCommand("views", "detail")); ok != c.detail {
				t.Errorf("show.detail registered %v, want %v", ok, c.detail)
			}
			if _, ok := e.reg.Get(plugin.ShowCommand("views", "board")); ok != c.list {
				t.Errorf("show.board registered %v, want %v", ok, c.list)
			}
		})
	}
}

// plugin.open refuses a built-in's surface, which is the app's own view, and names the command that
// opens that view; the package's other surfaces open as tabs.
func TestBuiltInSurfaceOpensNoTab(t *testing.T) {
	e := builtInEnv(t)
	store := layouttest.New(nil)
	store.Put(stateOf(t, `{"v":1,"current_space":"sp-a","default_space":"sp-a","spaces":[{"id":"sp-a","name":"Main","focus":"p-1","root":{"t":"pane","id":"p-1","active":"t-1","tabs":[{"id":"t-1","kind":"thread","thread":"s-1"}]}}]}`))
	e.opts.Tabs = tabsOver{store}
	e.start()
	e.waitState("views", plugin.StateRunning)
	_, err := e.m.OpenPluginTab(t.Context(), plugin.SurfaceRef{Plugin: "views", Surface: "detail"}, plugin.Placement{})
	if !errors.Is(err, plugin.ErrFailedPrecondition) || !strings.Contains(err.Error(), "views.detail is the app's own pull request details, with no tab of its own: pr.open opens it") {
		t.Errorf("open detail: %v", err)
	}
	if _, err := e.m.OpenPluginTab(t.Context(), plugin.SurfaceRef{Plugin: "views", Surface: "board"}, plugin.Placement{}); err != nil {
		t.Errorf("open board: %v", err)
	}
}

// It cannot be turned off or removed, and the refusal says how to change it instead.
func TestBuiltInCannotBeTurnedOffOrRemoved(t *testing.T) {
	ctx := t.Context()
	e := builtInEnv(t)
	m := e.start()
	e.waitState("views", plugin.StateRunning)
	for what, err := range map[string]error{
		"disable": func() error { _, err := m.Disable(ctx, "views"); return err }(),
		"remove":  func() error { _, err := m.Uninstall(ctx, "views", false); return err }(),
		"purge":   func() error { _, err := m.Uninstall(ctx, "views", true); return err }(),
	} {
		if !errors.Is(err, plugin.ErrFailedPrecondition) || !strings.Contains(err.Error(), "copy it") || !strings.Contains(err.Error(), "--from views") {
			t.Errorf("%s: %v", what, err)
		}
	}
	if p := e.waitState("views", plugin.StateRunning); !p.Enabled {
		t.Fatalf("after the refusals %+v", p)
	}
}

// What the user did to the package before it was built in does not count for it: a removal, or
// turning it off.
func TestBuiltInIgnoresAnEarlierRemovalOrOff(t *testing.T) {
	ctx := t.Context()
	for _, earlier := range []string{"removed", "off"} {
		t.Run(earlier, func(t *testing.T) {
			e := builtInEnv(t)
			e.opts.BuiltIns = map[string]plugin.BuiltIn{}
			m := e.start()
			if _, err := m.Enable(ctx, "views", true); err != nil {
				t.Fatal(err)
			}
			var err error
			if earlier == "removed" {
				_, err = m.Uninstall(ctx, "views", false)
			} else {
				_, err = m.Disable(ctx, "views")
			}
			if err != nil {
				t.Fatal(err)
			}
			if err := m.Close(); err != nil {
				t.Fatal(err)
			}
			e.opts.BuiltIns = prView
			e.start()
			if p := e.waitState("views", plugin.StateRunning); !p.Enabled || p.NeedsConsent || p.BuiltIn["detail"] != "pr" {
				t.Fatalf("built in after it was %s: %+v", earlier, p)
			}
		})
	}
}

// No other package takes a built-in's name: a folder of that name stays unused, and one cannot be
// installed or linked.
func TestBuiltInKeepsItsName(t *testing.T) {
	ctx := t.Context()
	e := builtInEnv(t)
	mf := testManifest("views")
	folder := e.install(e.opts.Dir, "views", "ok", mf)
	m := e.start()
	p := e.waitState("views", plugin.StateRunning)
	if p.Installed == nil || p.Installed.Kind != plugin.KindBundled || !strings.Contains(strings.Join(p.Issues, "\n"), folder+" is not used") {
		t.Fatalf("with a folder of its name %+v", p)
	}
	if _, err := os.Stat(filepath.Join(folder, "plugin.json")); err != nil {
		t.Fatalf("the folder was touched: %v", err)
	}
	other := e.install(e.opts.Home, "views", "ok", mf)
	if _, err := m.Install(ctx, plugin.InstallRequest{Ref: other}); !errors.Is(err, plugin.ErrFailedPrecondition) {
		t.Fatalf("install over a built-in: %v", err)
	}
}

// A copy is an ordinary plugin: off, asked about, and nobody's built-in.
func TestBuiltInCopyIsOrdinary(t *testing.T) {
	e := builtInEnv(t)
	m := e.start()
	e.waitState("views", plugin.StateRunning)
	p, err := m.CopyBundled(t.Context(), "views", "", "")
	if err != nil || p.Enabled || !p.NeedsConsent || len(p.BuiltIn) != 0 {
		t.Fatalf("copy %+v %v", p, err)
	}
	if _, err := m.Disable(t.Context(), p.Name); err != nil {
		t.Fatalf("the copy can be turned off: %v", err)
	}
}

// Only a bundled package that runs no programs, with a surface that provides the view, is a
// built-in. Another entry is left out, and the package stays an ordinary bundled one.
func TestCheckBuiltIns(t *testing.T) {
	for name, c := range map[string]struct {
		catalog fs.FS
		views   map[string]plugin.BuiltIn
		want    string
	}{
		"valid":         {viewsCatalog(t), prView, ""},
		"executable":    {viewsCatalog(t, "bin/views"), prView, "without an executable"},
		"no package":    {viewsCatalog(t), map[string]plugin.BuiltIn{"pr": {Package: "other", Surface: "detail"}}, "built-in other"},
		"no surface":    {viewsCatalog(t), map[string]plugin.BuiltIn{"pr": {Package: "views", Surface: "list"}}, `no surface "list"`},
		"another view":  {viewsCatalog(t), map[string]plugin.BuiltIn{"pr": {Package: "views", Surface: "board"}}, `has to provide "pr"`},
		"no such view":  {viewsCatalog(t), map[string]plugin.BuiltIn{"inbox": {Package: "views", Surface: "detail"}}, `no view is called "inbox"`},
		"another kind":  {viewsCatalog(t), map[string]plugin.BuiltIn{"diff": {Package: "views", Surface: "detail"}}, `has to provide "diff"`},
		"some files":    {viewsCatalog(t), map[string]plugin.BuiltIn{"file": {Package: "views", Surface: "table"}}, "has to draw every file"},
		"file viewer":   {viewsCatalog(t), map[string]plugin.BuiltIn{"file": {Package: "views", Surface: "file"}}, ""},
		"no gallery":    {viewsCatalog(t), map[string]plugin.BuiltIn{"file": {Package: "views", Surface: "images"}}, "has to draw the Gallery tabs too"},
		"the app's map": {plugins.Bundled, plugin.BuiltIns(), ""},
	} {
		t.Run(name, func(t *testing.T) {
			err := plugin.CheckBuiltIns(c.catalog, c.views)
			if (c.want == "") != (err == nil) || (err != nil && !strings.Contains(err.Error(), c.want)) {
				t.Fatalf("got %v, want %q", err, c.want)
			}
		})
	}
	e := builtInEnv(t)
	e.opts.BuiltIns = map[string]plugin.BuiltIn{"pr": {Package: "views", Surface: "board"}}
	m := e.start()
	if p, ok := m.Snapshot().Plugin("views"); !ok || p.Enabled || !p.NeedsConsent || len(p.BuiltIn) != 0 {
		t.Fatalf("with an entry left out %+v", p)
	}
}

// A plugin chosen for a view before it had a built-in keeps it after: the app's own (its map, from
// its catalog) draw the views only where nothing chosen can.
func TestChosenPluginKeepsItsViews(t *testing.T) {
	e := newEnv(t, func(o *plugin.Options) { o.Bundled = plugins.Bundled })
	m := e.start()
	e.waitState("pull-requests", plugin.StateRunning)
	e.waitState("file-viewer", plugin.StateRunning)
	e.waitState("diff-viewer", plugin.StateRunning)
	dir := t.TempDir()
	manifest := `{"name":"third","protocol":2,"version":"1.0.0","surfaces":[
		{"id":"list","title":"List","scope":"global","provides":"prs","entry":"ui/index.html"},
		{"id":"one","title":"One","scope":"pr","provides":"pr","entry":"ui/index.html"},
		{"id":"file","title":"File","scope":"file","provides":"file","entry":"ui/index.html"},
		{"id":"changes","title":"Changes","scope":"worktree","provides":"diff","entry":"ui/index.html"}]}`
	for name, text := range map[string]string{"plugin.json": manifest, "ui/index.html": "<p>third</p>"} {
		if err := os.MkdirAll(filepath.Dir(filepath.Join(dir, name)), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, name), []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := m.Dev(t.Context(), dir, true, false, false); err != nil {
		t.Fatal(err)
	}
	e.waitState("third", plugin.StateRunning)
	for view, c := range map[string]struct{ chosen, builtIn string }{
		hostkit.ViewPRs:  {"plugin.third.list", "plugin.pull-requests.queue"},
		hostkit.ViewPR:   {"plugin.third.one", "plugin.pull-requests.detail"},
		hostkit.ViewFile: {"plugin.third.file", "plugin.file-viewer.file"},
		hostkit.ViewDiff: {"plugin.third.changes", "plugin.diff-viewer.diff"},
	} {
		if got := m.Snapshot().DrawnBy(view, c.chosen, ""); got != c.chosen {
			t.Errorf("%s chosen: DrawnBy = %q, want the choice", view, got)
		}
		if got := m.Snapshot().DrawnBy(view, "", ""); got != c.builtIn {
			t.Errorf("%s with none chosen: DrawnBy = %q, want %q", view, got, c.builtIn)
		}
		// A built-in was a plugin to choose before it was built in: that choice draws it still.
		if got := m.Snapshot().DrawnBy(view, c.builtIn, ""); got != c.builtIn {
			t.Errorf("%s with its built-in chosen: DrawnBy = %q, want it", view, got)
		}
	}
}
