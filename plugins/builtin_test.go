package plugins_test

import (
	"testing"

	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/plugins"
)

// Each built-in view of the app is a bundled package that runs no programs, with a surface that
// provides its view. The pull requests preview would qualify for both of its views.
func TestBuiltInsAreBundledViews(t *testing.T) {
	if err := plugin.CheckBuiltIns(plugins.Bundled, plugin.BuiltIns()); err != nil {
		t.Error(err)
	}
	preview := map[string]plugin.BuiltIn{
		"prs": {Package: "pull-requests-preview", Surface: "queue"},
		"pr":  {Package: "pull-requests-preview", Surface: "detail"},
	}
	if err := plugin.CheckBuiltIns(plugins.Bundled, preview); err != nil {
		t.Error(err)
	}
}
