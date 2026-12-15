package plugin

import (
	"context"
	"encoding/json"

	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// ArtifactNavigation reports a pull request destination a trusted HTML page may open.
func ArtifactNavigation(name string) bool {
	op, ok := pageapi.Lookup(name)
	return ok && op.Kind == pageapi.Navigation && op.Needs != pageapi.InstalledPlugin
}

// NavigateArtifact applies the same target validation and placement rules as
// a plugin. The PageService owns the call's lifetime and host-only responses.
func (m *Manager) NavigateArtifact(ctx context.Context, caller, name, args string) (json.RawMessage, error) {
	if !ArtifactNavigation(name) || caller == "" {
		return nil, ErrInvalidArgument
	}
	op, _ := pageapi.Lookup(name)
	result, err := m.navigatePage(ctx, navigationCaller{name: caller}, op, FrontendCall{Command: name, ArgsJSON: args, Interactive: true})
	return result.JSON, err
}
