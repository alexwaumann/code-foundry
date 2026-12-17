package pluginsdk

import "testing"

func TestFrontendManifest(t *testing.T) {
	for _, tc := range []struct {
		name  string
		edit  func(*Manifest)
		valid bool
	}{
		{"page", func(*Manifest) {}, true},
		{"with an executable", func(m *Manifest) {
			m.Exec = []string{"app"}
			if !m.HasFrontend() || m.FrontendOnly() {
				t.Fatal("wrong runtime")
			}
		}, true},
		{"invalid entry", func(m *Manifest) {
			m.Exec = []string{"app"}
			m.Surfaces[0].Entry = "../bad.html"
		}, false},
		{"without an entry", func(m *Manifest) { m.Surfaces = append(m.Surfaces, SurfaceSpec{ID: "more", Title: "More"}) }, false},
		{"commands", func(m *Manifest) { m.Commands = []CommandSpec{{Name: "go", Title: "Go"}} }, false},
		{"any permissions", func(m *Manifest) {
			m.Permissions = Permissions{API: true, Secrets: true, Commands: []string{"plugin.enable", "pr.*", "No Such"}, Capabilities: []string{"made.up"}}
		}, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			m := Manifest{Name: "sample", Version: "1.0.0", Protocol: 1, UIVersion: 2, Surfaces: []SurfaceSpec{{ID: "board", Title: "Board", Entry: "ui/views/index.html"}}}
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
