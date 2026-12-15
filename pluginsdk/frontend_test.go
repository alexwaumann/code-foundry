package pluginsdk

import (
	"slices"
	"testing"
)

func TestFrontendManifest(t *testing.T) {
	for _, tc := range []struct {
		name  string
		edit  func(*Manifest)
		valid bool
	}{
		{"page", func(*Manifest) {}, true},
		{"executable", func(m *Manifest) { m.Exec = []string{"app"} }, true},
		{"hybrid", func(m *Manifest) {
			m.Exec = []string{"app"}
			m.Surfaces = append([]SurfaceSpec{{ID: "overview", Title: "Overview"}}, m.Surfaces...)
			if !m.HasFrontend() || m.FrontendOnly() {
				t.Fatal("wrong runtime")
			}
		}, true},
		{"invalid hybrid entry", func(m *Manifest) {
			m.Exec = []string{"app"}
			m.Surfaces[0].Entry = "../bad.html"
		}, false},
		{"mixed", func(m *Manifest) { m.Surfaces = append(m.Surfaces, SurfaceSpec{ID: "more", Title: "More"}) }, false},
		{"commands", func(m *Manifest) { m.Commands = []CommandSpec{{Name: "go", Title: "Go"}} }, false},
		{"any permissions", func(m *Manifest) {
			m.Permissions = Permissions{API: true, Secrets: true, Commands: []string{"plugin.enable", "pr.*", "No Such"}, Capabilities: []string{"made.up"}}
		}, true},
		{"settings", func(m *Manifest) { m.Surfaces[0].Placement = []string{"settings"} }, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			m := Manifest{Name: "sample", Version: "1.0.0", Protocol: 1, Surfaces: []SurfaceSpec{{ID: "board", Title: "Board", Entry: "ui/views/index.html"}}}
			tc.edit(&m)
			if err := m.Validate(); (err == nil) != tc.valid {
				t.Fatalf("Validate = %v, want valid %v", err, tc.valid)
			}
		})
	}
	for _, p := range []string{"./ui/index.html", "/ui/index.html", "ui//app.js", "ui/../plugin.json", "ui/.env", "ui/%2Fh", "ui/foo#bar", "ui/a?b", "ui/a\\b", "app.js"} {
		if FrontendPath(p) {
			t.Errorf("accepted %q", p)
		}
	}
}

func TestPageCommands(t *testing.T) {
	names := PageCommands()
	if !slices.IsSorted(names) || !slices.Contains(names, "pr.merge") || slices.Contains(names, "plugin.enable") {
		t.Fatalf("page commands %q", names)
	}
	for _, name := range names {
		if _, ok := PageCommand(name); !ok {
			t.Errorf("%s has no spec", name)
		}
	}
	if _, ok := PageCommand("plugin.enable"); ok {
		t.Error("plugin management is open to pages")
	}
}
