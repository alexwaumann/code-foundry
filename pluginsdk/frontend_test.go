package pluginsdk

import "testing"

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
			m.Permissions.API = true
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
		{"host access", func(m *Manifest) { m.Permissions.API = true }, false},
		{"exact host grants", func(m *Manifest) {
			m.Permissions.Commands = []string{"project.list", "workspace.list", "thread.list", "pr.checks", "pr.viewer", "pr.dashboard", "pr.detail", "pr.branch", "pr.reviewers", "thread.get", "thread.pin", "thread.rename", "thread.archive"}
		}, true},
		{"pull request actions", func(m *Manifest) {
			m.Permissions.Commands = []string{"pr.refresh", "pr.close", "pr.reopen", "pr.ready", "pr.draft", "pr.revert", "pr.checkbox", "pr.review.request", "pr.review", "pr.comment", "pr.merge", "pr.auto-merge"}
		}, true},
		{"management", func(m *Manifest) { m.Permissions.Commands = []string{"plugin.enable"} }, false},
		{"resource wildcard", func(m *Manifest) { m.Permissions.Commands = []string{"pr.*"} }, false},
		{"wildcard", func(m *Manifest) { m.Permissions.Commands = []string{"terminal.*"} }, false},
		{"other command", func(m *Manifest) { m.Permissions.Commands = []string{"thread.send"} }, false},
		{"settings", func(m *Manifest) { m.Surfaces[0].Placement = []string{"settings"} }, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			m := Manifest{Name: "sample", Version: "1.0.0", Protocol: 1, Surfaces: []SurfaceSpec{{ID: "board", Title: "Board", Entry: "ui/views/index.html"}},
				Permissions: Permissions{Commands: []string{"terminal.new", "thread.open"}, Events: []string{"threads"}}}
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
