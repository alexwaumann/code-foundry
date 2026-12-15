package plugin

import (
	"context"
	"encoding/json"

	"github.com/alexwaumann/code-foundry/pluginsdk"
)

// ArtifactNavigation reports a pull request destination a trusted HTML page may open.
func ArtifactNavigation(name string) bool {
	spec, ok := pluginsdk.PageCommand(name)
	return ok && !spec.Plugin && spec.Navigation
}

// NavigateArtifact applies the same target validation and placement rules as
// a plugin. The PageService owns the call's lifetime and host-only responses.
func (m *Manager) NavigateArtifact(ctx context.Context, caller, name, args string) (json.RawMessage, error) {
	if !ArtifactNavigation(name) || caller == "" {
		return nil, ErrInvalidArgument
	}
	spec, _ := pluginsdk.PageCommand(name)
	result, err := m.navigatePage(ctx, navigationCaller{name: caller}, spec, FrontendCall{Command: name, ArgsJSON: args, Interactive: true})
	return result.JSON, err
}
