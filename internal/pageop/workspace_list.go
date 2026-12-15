package pageop

import (
	"context"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.OneShot(pageapi.WorkspaceList, workspaceList{d}) })
}

// workspaceList is every workspace, without the instructions in its folder.
type workspaceList struct{ Deps }

func (workspaceList) Normalize(*pageapi.None) error { return nil }

func (p workspaceList) Read(ctx context.Context, _ pageapi.None) (pageapi.WorkspaceListResult, error) {
	res, err := answer(p.Workspace.List(ctx, connect.NewRequest(&v1.ListWorkspacesRequest{})))
	if err != nil {
		return pageapi.WorkspaceListResult{}, err
	}
	return WorkspaceListResult(res.GetWorkspaces()), nil
}

// WorkspaceListResult is what a page gets of several workspaces.
func WorkspaceListResult(list []*v1.Workspace) (out pageapi.WorkspaceListResult) {
	for _, w := range list {
		out.Workspaces = append(out.Workspaces, WorkspaceSummary(w))
	}
	return out
}

// WorkspaceSummary is what a page gets of a workspace, from a read and from an event.
func WorkspaceSummary(w *v1.Workspace) pageapi.WorkspaceSummary {
	return pageapi.WorkspaceSummary{ID: w.GetId(), Name: w.GetName(), Members: w.GetMembers(), RootPath: w.GetRootPath()}
}
