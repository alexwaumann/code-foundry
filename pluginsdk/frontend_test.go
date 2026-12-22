package pluginsdk

import "testing"

func TestFrontendManifest(t *testing.T) {
	for _, tc := range []struct {
		name  string
		edit  func(*Manifest)
		valid bool
	}{
		{"page", func(*Manifest) {}, true},
		{"with an executable", func(m *Manifest) { m.Exec = []string{"app"} }, true},
		{"invalid entry", func(m *Manifest) {
			m.Exec = []string{"app"}
			m.Surfaces[0].Entry = "../bad.html"
		}, false},
		{"without an entry", func(m *Manifest) { m.Surfaces = append(m.Surfaces, SurfaceSpec{ID: "more", Title: "More"}) }, false},
		{"commands", func(m *Manifest) { m.Commands = []CommandSpec{{Name: "go", Title: "Go"}} }, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			m := Manifest{Name: "sample", Version: "1.0.0", Protocol: ProtocolVersion, Surfaces: []SurfaceSpec{{ID: "board", Title: "Board", Entry: "ui/views/index.html"}}}
			tc.edit(&m)
			if err := m.validate(); (err == nil) != tc.valid {
				t.Fatalf("validate = %v, want valid %v", err, tc.valid)
			}
		})
	}
}
