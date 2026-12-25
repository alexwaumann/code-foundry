package plugin_test

import (
	"slices"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// What a trusted HTML page may call is every page operation that needs neither an installed
// plugin nor a view's File tab, each of one kind.
func TestArtifactOperations(t *testing.T) {
	var plugins []string
	for _, op := range pageapi.Operations() {
		name, kinds := op.Name, 0
		for _, is := range []bool{plugin.ArtifactAction(name), plugin.ArtifactRead(name, false)} {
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
	if want := []string{"file.discard", "file.edit", "file.unsaved", "plugin.open"}; !slices.Equal(plugins, want) {
		t.Errorf("only for plugins: %v, want %v", plugins, want)
	}
	for _, name := range []string{"", "plugin.new", "plugin.act", "pr.merge "} {
		if plugin.ArtifactAction(name) || plugin.ArtifactRead(name, false) {
			t.Errorf("admitted %q", name)
		}
	}
}

// What a page may prefetch is declared: a read that tells of its changes, or one whose
// arguments name the value itself. The answer of any other could be outdated with nobody to
// say so, and an address is for the page that asks.
func TestPrefetchable(t *testing.T) {
	var not []string
	for _, op := range pageapi.Operations() {
		if op.Kind == pageapi.Read && !op.Prefetch() {
			not = append(not, op.Name)
		} else if op.Kind != pageapi.Read && op.Prefetch() {
			t.Errorf("%s is no read", op.Name)
		}
	}
	want := []string{
		"ember.archive.read", "ember.recall", "ember.task.version", "ember.task.version.file",
		"file.apps", "file.directories", "file.ignored", "file.infer", "file.match", "file.read", "file.search", "file.unsaved", "file.viewable",
		"pr.image", "project.inspect", "project.publish-owners", "repo.get", "repo.search",
		"thread.commands.builtin", "thread.placement", "thread.request", "thread.search", "worktree.cleanable",
	}
	if !slices.Equal(not, want) {
		t.Errorf("not prefetched: %v, want %v", not, want)
	}
}
