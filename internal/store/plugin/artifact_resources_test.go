package plugin_test

import (
	"errors"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/store/plugin"
)

// What a trusted file cannot read or follow, whatever answers the others.
func TestArtifactReads(t *testing.T) {
	m := newEnv(t, nil).start()
	for _, name := range []string{"pr.close", "pr.show", "thread.send", "thread.open", "page.get", "companion.status", "pr.unknown"} {
		if got := m.ReadArtifactResource(t.Context(), name, "{}"); !errors.Is(got.Err, plugin.ErrInvalidArgument) || got.Data != nil {
			t.Errorf("read %s: %+v", name, got)
		}
	}
	for _, name := range []string{"pr.file", "pr.diff", "pr.checks", "thread.item", "thread.search", "project.list", "workspace.list", "pr.merge"} {
		if _, err := m.WatchArtifactResource(t.Context(), "doc", name, "{}"); !errors.Is(err, plugin.ErrInvalidArgument) {
			t.Errorf("watched %s: %v", name, err)
		}
	}
	// A declared read that nothing answers is the app's mistake, not the page's.
	if got := m.ReadArtifactResource(t.Context(), "pr.viewer", "{}"); !errors.Is(got.Err, plugin.ErrFailedPrecondition) || got.Data != nil {
		t.Errorf("a read without a provider: %+v", got)
	}
}
