package pageop

import (
	"context"
	"errors"

	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.WorkspaceGet, workspaceGet{d}) })
}

// workspaceGet is one workspace, as workspace.list has it.
type workspaceGet struct{ Deps }

func (workspaceGet) Normalize(a *pageapi.WorkspaceGetArgs) error {
	if a.ID == "" {
		return errors.New("expected a workspace's id")
	}
	return nil
}

func (p workspaceGet) Read(ctx context.Context, a pageapi.WorkspaceGetArgs) (pageapi.WorkspaceSummary, error) {
	list, err := p.workspaces(ctx, a.ID)
	if err != nil {
		return pageapi.WorkspaceSummary{}, err
	}
	for _, w := range list {
		if w.GetId() == a.ID {
			return WorkspaceSummary(w), nil
		}
	}
	return pageapi.WorkspaceSummary{}, pageapi.Errorf(pageapi.NotFound, "no workspace with the id %q", a.ID)
}

func (p workspaceGet) Changes(a pageapi.WorkspaceGetArgs) []plugin.Change {
	return []plugin.Change{p.workspaceChange(a.ID)}
}
