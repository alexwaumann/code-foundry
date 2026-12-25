package plugin_test

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk"
)

// viewsCatalog is a catalog with one package, views, whose surface detail can draw a pull request.
func viewsCatalog(t *testing.T, exec ...string) fstest.MapFS {
	t.Helper()
	mf := pluginsdk.Manifest{Name: "views", DisplayName: "Views", Protocol: pluginsdk.ProtocolVersion, Version: "1.0.0", Exec: exec,
		Surfaces: []pluginsdk.SurfaceSpec{
			{ID: "detail", Title: "Detail", Entry: "ui/index.html", Scope: "pr", Provides: "pr"},
			{ID: "board", Title: "Board", Entry: "ui/index.html", Scope: "global"},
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
		catalog fstest.MapFS
		views   map[string]plugin.BuiltIn
		want    string
	}{
		"valid":         {viewsCatalog(t), prView, ""},
		"executable":    {viewsCatalog(t, "bin/views"), prView, "without an executable"},
		"no package":    {viewsCatalog(t), map[string]plugin.BuiltIn{"pr": {Package: "other", Surface: "detail"}}, "built-in other"},
		"no surface":    {viewsCatalog(t), map[string]plugin.BuiltIn{"pr": {Package: "views", Surface: "list"}}, `no surface "list"`},
		"another view":  {viewsCatalog(t), map[string]plugin.BuiltIn{"pr": {Package: "views", Surface: "board"}}, `has to provide "pr"`},
		"no such view":  {viewsCatalog(t), map[string]plugin.BuiltIn{"inbox": {Package: "views", Surface: "detail"}}, `no view is called "inbox"`},
		"another kind":  {viewsCatalog(t), map[string]plugin.BuiltIn{"pr-diff": {Package: "views", Surface: "detail"}}, `has to provide "pr-diff"`},
		"the app's map": {viewsCatalog(t), plugin.BuiltIns(), ""},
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
