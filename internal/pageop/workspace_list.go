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
	var out pageapi.WorkspaceListResult
	res, err := answer(p.Workspace.List(ctx, connect.NewRequest(&v1.ListWorkspacesRequest{})))
	if err != nil {
		return out, err
	}
	for _, w := range res.GetWorkspaces() {
		out.Workspaces = append(out.Workspaces, pageapi.WorkspaceSummary{ID: w.GetId(), Name: w.GetName(), Members: w.GetMembers(), RootPath: w.GetRootPath()})
	}
	return out, nil
}
