package plugin

import (
	"context"
	"encoding/json"
	"slices"

	"github.com/alexwaumann/code-foundry/pluginsdk"
)

// ArtifactNavigationGroup only exposes the reviewed PR destinations. Neither
// surface.open nor the plugin's own thread and terminal affordances apply.
func ArtifactNavigationGroup(name string) (string, bool) {
	var want string
	switch name {
	case "pr.show", "pr.diff.show", "pr.github.open", "pr.search.open", "pr.link.copy", "pr.link.open", "pr.branch.copy":
		want = "pr.read"
	case "pr.thread.link", "pr.thread.ask", "pr.thread.explain", "pr.thread.fix", "pr.thread.task":
		want = "pr.tasks"
	default:
		return "", false
	}
	spec, ok := pluginsdk.PageCommand(name)
	if ok && spec.Navigation {
		for _, group := range artifactCapabilities {
			if group.Name == want && slices.Contains(group.PageOnly, name) {
				return want, true
			}
		}
	}
	return "", false
}

// NavigateArtifact applies the same target validation and placement rules as
// a plugin. The PageService owns the grant lifetime and host-only responses.
func (m *Manager) NavigateArtifact(ctx context.Context, caller, name, args string) (json.RawMessage, error) {
	group, ok := ArtifactNavigationGroup(name)
	if !ok || caller == "" {
		return nil, ErrInvalidArgument
	}
	spec, _ := pluginsdk.PageCommand(name)
	result, err := m.navigatePage(ctx, navigationCaller{name: caller, detail: group == "pr.read"}, spec, FrontendCall{Command: name, ArgsJSON: args, Interactive: true})
	return result.JSON, err
}
