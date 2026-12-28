package settings

import (
	"os"
	"slices"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/pluginsdk/unstable/hostkit"
)

// A plugin the user turned off or removed is no longer the default for any view: those settings
// are cleared in the file and published, and another plugin's choice stays.
func TestForgetPluginViews(t *testing.T) {
	ctx := t.Context()
	s, _, path := openTest(t, "")
	if _, err := s.Update(ctx, map[string]string{
		"plugins.file_view": "plugin.reader.file", "plugins.diff_view": "plugin.reader.diff",
		"plugins.pull_request_view": "plugin.reader-two.pr", "plugins.projects_view": "plugin.other.projects",
	}); err != nil {
		t.Fatal(err)
	}
	published := s.watch(ctx)

	titles, err := s.ForgetPluginViews(ctx, "reader")
	if err != nil {
		t.Fatal(err)
	}
	want := []string{}
	for _, role := range hostkit.ViewRoles() {
		if role.Name == hostkit.ViewFile || role.Name == hostkit.ViewDiff {
			want = append(want, role.Title)
		}
	}
	if !slices.Equal(titles, want) {
		t.Errorf("titles = %q, want %q", titles, want)
	}
	views := waitFor(t, published, func(sn *Snapshot) bool { return sn.Settings.Plugins.Views[hostkit.ViewFile] == "" }).Settings.Plugins.Views
	if views[hostkit.ViewDiff] != "" || views[hostkit.ViewPR] != "plugin.reader-two.pr" || views[hostkit.ViewProjects] != "plugin.other.projects" {
		t.Errorf("views = %v: only reader's are cleared, not reader-two's or other's", views)
	}
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(data), "plugin.reader.") || !strings.Contains(string(data), "plugin.reader-two.pr") {
		t.Errorf("file:\n%s", data)
	}

	// Chosen for nothing: nothing is written.
	if titles, err := s.ForgetPluginViews(ctx, "reader"); err != nil || titles != nil {
		t.Errorf("again = %q, %v", titles, err)
	}
}
