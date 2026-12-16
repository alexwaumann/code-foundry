package pageop

import (
	"context"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.ProjectList, projectList{d}) })
}

// projectList is every registered project.
type projectList struct{ Deps }

func (projectList) Normalize(*pageapi.None) error { return nil }

func (p projectList) Read(ctx context.Context, _ pageapi.None) (pageapi.ProjectListResult, error) {
	res, err := answer(p.Project.List(ctx, connect.NewRequest(&v1.ListProjectsRequest{})))
	if err != nil {
		return pageapi.ProjectListResult{}, err
	}
	return ProjectListResult(res.GetProjects()), nil
}

func (p projectList) Changes(pageapi.None) []plugin.Change {
	return []plugin.Change{p.projectChange("")}
}

// projectChange is a change of the project with this id, or of any for "". The store says it
// also for what no checkout shows, such as a new name.
func (d Deps) projectChange(id string) plugin.Change {
	return plugin.On(d.Bus, func(e project.Event) bool {
		switch e := e.(type) {
		case project.ProjectUpdated:
			return id == "" || e.Project.ID == id
		case project.ProjectRemoved:
			return id == "" || e.ID == id
		}
		return false
	})
}

// ProjectListResult is what a page gets of several projects.
func ProjectListResult(list []*v1.Project) (out pageapi.ProjectListResult) {
	for _, p := range list {
		out.Projects = append(out.Projects, ProjectSummary(p))
	}
	return out
}

// ProjectSummary is what a page gets of a project, from a read and from an event.
func ProjectSummary(p *v1.Project) pageapi.ProjectSummary {
	return pageapi.ProjectSummary{
		ID: p.GetId(), Path: p.GetPath(), Name: p.GetName(), DefaultBranch: p.GetDefaultBranch(), GithubSlug: p.GetGithubSlug(), Git: p.GetGit(),
		RegisteredAt: timeOf(p.GetRegisteredAt()), Error: p.GetError(), OriginPath: p.GetOriginPath(), IncludeIgnored: p.GetIncludeIgnored(),
	}
}
