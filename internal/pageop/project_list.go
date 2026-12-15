package pageop

import (
	"context"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.OneShot(pageapi.ProjectList, projectList{d}) })
}

// projectList is every registered project.
type projectList struct{ Deps }

func (projectList) Normalize(*pageapi.None) error { return nil }

func (p projectList) Read(ctx context.Context, _ pageapi.None) (pageapi.ProjectListResult, error) {
	var out pageapi.ProjectListResult
	res, err := answer(p.Project.List(ctx, connect.NewRequest(&v1.ListProjectsRequest{})))
	if err != nil {
		return out, err
	}
	for _, x := range res.GetProjects() {
		out.Projects = append(out.Projects, pageapi.ProjectSummary{
			ID: x.GetId(), Path: x.GetPath(), Name: x.GetName(), DefaultBranch: x.GetDefaultBranch(), GithubSlug: x.GetGithubSlug(), Git: x.GetGit(),
		})
	}
	return out, nil
}
