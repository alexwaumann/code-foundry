package plugins_test

import (
	"testing"

	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/plugins"
)

// Each built-in view of the app is a bundled package that runs no programs, with a surface that
// provides its view.
func TestBuiltInsAreBundledViews(t *testing.T) {
	if err := plugin.CheckBuiltIns(plugins.Bundled, plugin.BuiltIns()); err != nil {
		t.Error(err)
	}
}
