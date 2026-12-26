package plugin_test

import (
	"encoding/json"
	"os"
	"testing"
	"testing/fstest"

	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk"
	"github.com/alexwaumann/code-foundry/pluginsdk/unstable/hostkit"
)

// fileViewCatalog is a catalog with one package, viewer, whose surface file draws File and Gallery tabs.
func fileViewCatalog(t *testing.T) fstest.MapFS {
	t.Helper()
	mf := pluginsdk.Manifest{Name: "viewer", DisplayName: "Viewer", Protocol: pluginsdk.ProtocolVersion, Version: "1.0.0",
		Surfaces: []pluginsdk.SurfaceSpec{{ID: "file", Title: "File", Entry: "ui/index.html", Scope: pluginsdk.ScopeFile, Provides: hostkit.ViewFile, Gallery: true}}}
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
		if got := e.m.Snapshot().DrawnBy(hostkit.ViewFile, tc.chosen, ""); got != tc.want {
			t.Errorf("%s: DrawnBy = %q, want %q", tc.name, got, tc.want)
		}
	}
	if _, err := e.m.Disable(t.Context(), "reader"); err != nil {
		t.Fatal(err)
	}
	e.waitState("reader", plugin.StateDisabled)
	if got := e.m.Snapshot().DrawnBy(hostkit.ViewFile, reader, ""); got != builtIn {
		t.Errorf("a plugin that is off: DrawnBy = %q", got)
	}

	// With no built-in, the original.
	o := newReaderEnvWith(t, func(o *plugin.Options) { o.BuiltIns = map[string]plugin.BuiltIn{} })
	for chosen, want := range map[string]string{"": "", reader: reader, "plugin.reader.board": ""} {
		if got := o.m.Snapshot().DrawnBy(hostkit.ViewFile, chosen, ""); got != want {
			t.Errorf("no built-in, %q chosen: DrawnBy = %q, want %q", chosen, got, want)
		}
	}
}

// drawnByTable is testdata/drawn_by.json, which the window's and the mock's tests read too.
type drawnByTable struct {
	Plugins []struct {
		Name     string `json:"name"`
		BuiltIn  string `json:"builtIn"`
		Enabled  *bool  `json:"enabled"`
		Failed   bool   `json:"failed"`
		Surfaces []struct {
			ID       string   `json:"id"`
			Provides string   `json:"provides"`
			Files    []string `json:"files"`
			Pattern  string   `json:"pattern"`
		} `json:"surfaces"`
	} `json:"plugins"`
	Cases []struct {
		Why       string  `json:"why"`
		Chosen    string  `json:"chosen"`
		Path      *string `json:"path"`
		NoBuiltIn bool    `json:"noBuiltIn"`
		Want      string  `json:"want"`
	} `json:"cases"`
}

// A file view for some files draws those only, the same in the daemon, the window and the mock.
func TestDrawnByFiles(t *testing.T) {
	data, err := os.ReadFile("testdata/drawn_by.json")
	if err != nil {
		t.Fatal(err)
	}
	var table drawnByTable
	if err := json.Unmarshal(data, &table); err != nil {
		t.Fatal(err)
	}
	snapshot := func(builtIn bool) *plugin.Snapshot {
		s := &plugin.Snapshot{}
		for _, tp := range table.Plugins {
			if tp.BuiltIn != "" && !builtIn {
				continue
			}
			p := plugin.Plugin{Name: tp.Name, Enabled: tp.Enabled == nil || *tp.Enabled, State: plugin.StateRunning}
			if tp.Failed {
				p.State = plugin.StateFailed
			}
			for _, ts := range tp.Surfaces {
				if got := hostkit.FileGlobsPattern(ts.Files); got != ts.Pattern {
					t.Errorf("%s's pattern is %q, the daemon sends %q", tp.Name, ts.Pattern, got)
				}
				p.Manifest.Surfaces = append(p.Manifest.Surfaces, pluginsdk.SurfaceSpec{ID: ts.ID, Scope: pluginsdk.ScopeFile, Provides: ts.Provides, Files: ts.Files})
				if tp.BuiltIn != "" {
					p.BuiltIn = map[string]string{ts.ID: tp.BuiltIn}
				}
			}
			s.Plugins = append(s.Plugins, p)
		}
		return s
	}
	for _, tc := range table.Cases {
		path := ""
		if tc.Path != nil {
			path = *tc.Path
		}
		if got := snapshot(!tc.NoBuiltIn).DrawnBy(hostkit.ViewFile, tc.Chosen, path); got != tc.Want {
			t.Errorf("%s: DrawnBy(%q, %q) = %q, want %q", tc.Why, tc.Chosen, path, got, tc.Want)
		}
	}
}
