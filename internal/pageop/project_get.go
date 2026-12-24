package pageop

import (
	"context"
	"errors"

	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.ProjectGet, projectGet{d}) })
}

// projectGet is one project, as project.list has it.
type projectGet struct{ Deps }

func (projectGet) Normalize(a *pageapi.ProjectGetArgs) error {
	if a.ID == "" {
		return errors.New("expected a project's id")
	}
	return nil
}

func (p projectGet) Read(ctx context.Context, a pageapi.ProjectGetArgs) (pageapi.ProjectSummary, error) {
	res, err := plain(p.Project.Get(ctx, a.ID))
	if err != nil {
		return pageapi.ProjectSummary{}, err
	}
	return ProjectSummary(res), nil
}

func (p projectGet) Changes(a pageapi.ProjectGetArgs) []plugin.Change {
	return []plugin.Change{p.projectChange(a.ID)}
}
