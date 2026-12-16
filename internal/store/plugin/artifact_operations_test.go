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
	if want := []string{"companion.detach", "companion.focus", "companion.open", "companion.status", "surface.open"}; !slices.Equal(plugins, want) {
		t.Errorf("only for plugins: %v, want %v", plugins, want)
	}
	for _, name := range []string{"", "terminal.new", "plugin.enable", "pr.merge "} {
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
		"checkout.skills", "companion.status", "daemon.version", "editor.icon", "editor.list",
		"ember.archive.read", "ember.recall", "ember.reset.review", "ember.task.version", "ember.task.version.file",
		"file.directories", "file.ignored", "file.infer", "file.read", "file.search", "file.search.text", "file.url",
		"git.compare", "git.file", "git.log",
		"plugin.removals", "pr.image", "project.inspect", "project.publish-owners", "repo.get", "repo.search",
		"thread.attachment", "thread.commands.builtin", "thread.item", "thread.placement", "thread.prompts", "thread.pull-request-owner", "thread.search", "thread.snooze-events",
	}
	if !slices.Equal(not, want) {
		t.Errorf("not prefetched: %v, want %v", not, want)
	}
}
