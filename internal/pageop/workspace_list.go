package pageop

import (
	"context"
	"log/slog"
	"strings"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/publicrecord"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/workspace"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.WorkspaceList, workspaceList{d}) })
}

// workspaceList is every workspace, or one.
type workspaceList struct{ Deps }

func (workspaceList) Normalize(a *pageapi.WorkspaceListArgs) error {
	a.Workspace = strings.TrimSpace(a.Workspace)
	return nil
}

func (p workspaceList) Read(ctx context.Context, a pageapi.WorkspaceListArgs) (pageapi.WorkspaceListResult, error) {
	list, err := p.workspaces(ctx, a.Workspace)
	if err != nil || a.Workspace == "" {
		return WorkspaceListResult(list), err
	}
	for _, w := range list {
		if w.GetId() == a.Workspace {
			return WorkspaceListResult([]*v1.Workspace{w}), nil
		}
	}
	return pageapi.WorkspaceListResult{}, pageapi.Errorf(pageapi.NotFound, "no workspace with the id %q", a.Workspace)
}

func (p workspaceList) Changes(a pageapi.WorkspaceListArgs) []plugin.Change {
	return []plugin.Change{p.workspaceChange(a.Workspace)}
}

// workspaces are all of them. The store does not follow the files in a workspace's folder: it
// looks at them when one of its threads ends a turn, and when a window of the app connects. So
// they are looked at here too, only those of the workspace with this id unless it is "".
func (d Deps) workspaces(ctx context.Context, id string) ([]*v1.Workspace, error) {
	if err := d.ReadWorkspaceFolders(ctx, id); err != nil { // the rest is still worth having
		slog.WarnContext(ctx, "reading workspace folders", "workspace", id, "err", err)
	}
	return plain(d.Workspace.List(ctx))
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
	out.Items = []pageapi.WorkspaceSummary{}
	for _, w := range list {
		out.Items = append(out.Items, WorkspaceSummary(w))
	}
	return out
}

// WorkspaceSummary is what a page gets of a workspace, from a read and from an event.
func WorkspaceSummary(w *v1.Workspace) pageapi.WorkspaceSummary { return publicrecord.Workspace(w) }
