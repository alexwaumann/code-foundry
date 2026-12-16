package pageop

import (
	"context"
	"log/slog"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/workspace"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.WorkspaceList, workspaceList{d}) })
}

// workspaceList is every workspace.
type workspaceList struct{ Deps }

func (workspaceList) Normalize(*pageapi.None) error { return nil }

func (p workspaceList) Read(ctx context.Context, _ pageapi.None) (pageapi.WorkspaceListResult, error) {
	list, err := p.workspaces(ctx, "")
	return WorkspaceListResult(list), err
}

func (p workspaceList) Changes(pageapi.None) []plugin.Change {
	return []plugin.Change{p.workspaceChange("")}
}

// workspaces are all of them. The store does not follow the files in a workspace's folder: it
// looks at them when one of its threads ends a turn, and when a window of the app connects. So
// they are looked at here too, only those of the workspace with this id unless it is "".
func (d Deps) workspaces(ctx context.Context, id string) ([]*v1.Workspace, error) {
	if err := d.ReadWorkspaceFolders(ctx, id); err != nil { // the rest is still worth having
		slog.WarnContext(ctx, "reading workspace folders", "workspace", id, "err", err)
	}
	res, err := answer(d.Workspace.List(ctx, connect.NewRequest(&v1.ListWorkspacesRequest{})))
	return res.GetWorkspaces(), err
}

// workspaceChange is a change of the workspace with this id, or of any for "".
func (d Deps) workspaceChange(id string) plugin.Change {
	return plugin.On(d.Bus, func(e workspace.Event) bool {
		switch e := e.(type) {
		case workspace.Updated:
			return id == "" || e.Workspace.ID == id
		case workspace.Removed:
			return id == "" || e.ID == id
		}
		return false
	})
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
	return pageapi.WorkspaceSummary{
		ID: w.GetId(), Name: w.GetName(), Members: w.GetMembers(), RootPath: w.GetRootPath(), RootMissing: w.GetRootMissing(),
		CreatedAt: timeOf(w.GetCreatedAt()), DefaultPrimary: w.GetDefaultPrimary(), ManagedDir: w.GetManagedDir(),
		Instructions: w.GetInstructions(), Skills: w.GetSkills(),
	}
}
