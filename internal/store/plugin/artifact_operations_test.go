package plugin_test

import (
	"slices"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// What a trusted HTML page may call is every page operation that needs no installed plugin,
// each of one kind.
func TestArtifactOperations(t *testing.T) {
	var plugins []string
	for _, op := range pageapi.Operations() {
		name, kinds := op.Name, 0
		for _, is := range []bool{plugin.ArtifactAction(name), plugin.ArtifactRead(name, false), plugin.ArtifactNavigation(name)} {
			if is {
				kinds++
			}
		}
		if kinds == 0 {
			plugins = append(plugins, name)
		} else if kinds != 1 {
			t.Errorf("%s is of %d kinds", name, kinds)
		}
		if plugin.ArtifactRead(name, true) && !plugin.ArtifactRead(name, false) {
			t.Errorf("%s can be followed and not read", name)
		}
	}
	if want := []string{"companion.detach", "companion.focus", "companion.open", "companion.status", "surface.open"}; !slices.Equal(plugins, want) {
		t.Errorf("only for plugins: %v, want %v", plugins, want)
	}
	for _, name := range []string{"", "terminal.new", "plugin.enable", "pr.merge "} {
		if plugin.ArtifactAction(name) || plugin.ArtifactRead(name, false) || plugin.ArtifactNavigation(name) {
			t.Errorf("admitted %q", name)
		}
	}
}
