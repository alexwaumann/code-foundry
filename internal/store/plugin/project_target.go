package plugin

import (
	"fmt"
	"strings"

	"github.com/alexwaumann/code-foundry/pluginsdk"
)

// A project surface gets the project as its target, "project:<id>", and a workspace surface the
// workspace, "workspace:<id>": the pages of the app's Projects tab, which shows one or the other
// whatever is selected. The id is all of the context, so the target is the scope id too. In a tab
// of the plugin's own the surface has no target, and shows what is selected (scopeOf).

// parseProject and parseWorkspace take an id as the stores spell them, which a page never writes.
func parseProject(value string) (pluginsdk.UiContext, error) {
	if !itemID.MatchString(value) {
		return pluginsdk.UiContext{}, fmt.Errorf("%w: expected a project id, as project.list gives it", ErrInvalidArgument)
	}
	return pluginsdk.UiContext{ProjectID: value}, nil
}

func parseWorkspace(value string) (pluginsdk.UiContext, error) {
	if !itemID.MatchString(value) || !strings.HasPrefix(value, "w-") {
		return pluginsdk.UiContext{}, fmt.Errorf("%w: expected a workspace id, as workspace.list gives it", ErrInvalidArgument)
	}
	return pluginsdk.UiContext{WorkspaceID: value}, nil
}

// openProject and openWorkspace refuse one that is not there (any more): the app draws that
// itself, whatever draws the page.
func openProject(m *Manager, model *pluginsdk.UiContext, _ tabView) error {
	if m.opts.Facts != nil {
		if _, ok := m.opts.Facts.Project(model.ProjectID); !ok {
			return fmt.Errorf("%w: no project %s", ErrNotFound, model.ProjectID)
		}
	}
	return nil
}

func openWorkspace(m *Manager, model *pluginsdk.UiContext, _ tabView) error {
	if m.opts.Facts != nil {
		if _, ok := m.opts.Facts.Workspace(model.WorkspaceID); !ok {
			return fmt.Errorf("%w: no workspace %s", ErrNotFound, model.WorkspaceID)
		}
	}
	return nil
}
