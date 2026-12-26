package plugin_test

import (
	"encoding/json"
	"testing"
	"testing/fstest"

	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk"
	"github.com/alexwaumann/code-foundry/pluginsdk/unstable/hostkit"
)

// fileViewCatalog is a catalog with one package, viewer, whose surface file draws File tabs.
func fileViewCatalog(t *testing.T) fstest.MapFS {
	t.Helper()
	mf := pluginsdk.Manifest{Name: "viewer", DisplayName: "Viewer", Protocol: pluginsdk.ProtocolVersion, Version: "1.0.0",
		Surfaces: []pluginsdk.SurfaceSpec{{ID: "file", Title: "File", Entry: "ui/index.html", Scope: pluginsdk.ScopeFile, Provides: hostkit.ViewFile}}}
	data, err := json.Marshal(mf)
	if err != nil {
		t.Fatal(err)
	}
	return fstest.MapFS{"bundled/viewer/plugin.json": {Data: data}, "bundled/viewer/ui/index.html": {Data: []byte("viewer")}}
}

// What draws File tabs is the surface chosen while it can, else the built-in given in
// Options.BuiltIns, else the original.
func TestDrawnBy(t *testing.T) {
	const builtIn, reader = "plugin.viewer.file", "plugin.reader.file"
	withBuiltIn := func(o *plugin.Options) {
		o.Bundled, o.BuiltIns = fileViewCatalog(t), map[string]plugin.BuiltIn{hostkit.ViewFile: {Package: "viewer", Surface: "file"}}
	}
	e := newReaderEnvWith(t, withBuiltIn)
	e.waitState("viewer", plugin.StateRunning)
	for _, tc := range []struct{ name, chosen, want string }{
		{"none chosen", "", builtIn},
		{"the built-in chosen", builtIn, builtIn},
		{"a plugin chosen", reader, reader},
		{"a surface that draws another view", "plugin.reader.diff", builtIn},
		{"a surface that draws none", "plugin.reader.board", builtIn},
		{"a plugin that is not there", "plugin.gone.file", builtIn},
		{"no kind", "reader", builtIn},
	} {
		if got := e.m.Snapshot().DrawnBy(hostkit.ViewFile, tc.chosen); got != tc.want {
			t.Errorf("%s: DrawnBy = %q, want %q", tc.name, got, tc.want)
		}
	}
	if _, err := e.m.Disable(t.Context(), "reader"); err != nil {
		t.Fatal(err)
	}
	e.waitState("reader", plugin.StateDisabled)
	if got := e.m.Snapshot().DrawnBy(hostkit.ViewFile, reader); got != builtIn {
		t.Errorf("a plugin that is off: DrawnBy = %q", got)
	}

	// With no built-in, the original.
	o := newReaderEnvWith(t, func(o *plugin.Options) { o.BuiltIns = map[string]plugin.BuiltIn{} })
	for chosen, want := range map[string]string{"": "", reader: reader, "plugin.reader.board": ""} {
		if got := o.m.Snapshot().DrawnBy(hostkit.ViewFile, chosen); got != want {
			t.Errorf("no built-in, %q chosen: DrawnBy = %q, want %q", chosen, got, want)
		}
	}
}
