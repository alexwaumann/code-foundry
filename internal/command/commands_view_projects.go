package command

import (
	"context"
	"reflect"
	"strings"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// WorkspaceLister lists the workspaces (internal/api's Workspace): project.open --workspace
// resolves its ref through it.
type WorkspaceLister interface {
	List(context.Context) ([]*v1.Workspace, error)
}

// The Projects tab's params on one page: the project's or the workspace's id.
const (
	ViewProjectsProjectParam   = "project"
	ViewProjectsWorkspaceParam = "workspace"
)

// projectsCommand is project.open: the Projects page (the index, or the page the window
// showed last there), or one project's or workspace's page with --project or --workspace
// (the thread header's crumb opens its place this way); with --worktree too, its row is
// picked on the project's page.
func (d ViewDeps) projectsCommand() Command {
	return Command{
		Name: "project.open",
		Page: &PageAction{Navigation: true},
		// What a page's project.open gives; the message says where the tab is.
		JSON:  reflect.TypeFor[pageapi.NavigationResult](),
		Title: "Show Projects",
		Description: "Show the Projects page, its tab in the current space: each project's worktrees and each workspace's members, with their git state and actions; " +
			"--project or --workspace opens that one's page, and --worktree with --project picks the worktree's row there.",
		Category: "View",
		// No default chord since the shell: cmd+shift+j is terminal.cycle.
		Args: []ArgSpec{
			notForPages(pageFocusArg),
			// No Context: without one, the palette and a pane's + show the index.
			{Name: ViewProjectsProjectParam, Type: String, ID: ProjectID, Description: "Open this project's page: " + ProjectRefHelp},
			{Name: ViewProjectsWorkspaceParam, Type: String, Description: "Open this workspace's page: its id or name"},
			{Name: "worktree", Type: Path, Description: "With --project: pick this worktree's row on the project's page"},
			notForPages(openPaneArg),
		},
		Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
			res, err := d.runProjectOpen(ctx, uctx, a)
			if r, ok := res.JSON.(PageTabResult); ok {
				res.JSON = pageapi.NavigationResult{Existing: r.Existing, Focused: wantsFocus(uctx, a)}
				res.panel = &PanelResult{Windows: r.Windows, Tab: r.Tab, Pane: r.Pane, Space: r.Space, Existing: r.Existing}
			}
			return res, err
		},
	}
}

func (d ViewDeps) runProjectOpen(ctx context.Context, uctx Context, a Args) (Result, error) {
	project, ws := a.String(ViewProjectsProjectParam), strings.TrimSpace(a.String(ViewProjectsWorkspaceParam))
	switch {
	case project != "" && ws != "":
		return Result{}, InvalidArg(ViewProjectsWorkspaceParam, "give --project or --workspace, not both")
	case a.Path("worktree") != "" && project == "":
		return Result{}, InvalidArg("worktree", "give --project with --worktree: the project whose page has its row")
	case project != "":
		res, err := d.showPageTab(ctx, uctx, a, tabProjs, map[string]string{ViewProjectsProjectParam: project})
		if err != nil || a.Path("worktree") == "" {
			return res, err
		}
		// The page is open: each window moves its cursor to the worktree's row.
		EmitTo(d.Emitter, &v1.UiIntent{Intent: &v1.UiIntent_FocusProject_{FocusProject: &v1.UiIntent_FocusProject{
			ProjectId: project, WorktreePath: a.Path("worktree"),
		}}})
		return res, nil
	case ws != "":
		if d.Workspaces == nil {
			return d.showPageTab(ctx, uctx, a, tabProjs, map[string]string{ViewProjectsWorkspaceParam: ws})
		}
		w, err := findWorkspace(ctx, d.Workspaces, ws)
		if err != nil {
			return Result{}, err
		}
		return d.showPageTab(ctx, uctx, a, tabProjs, map[string]string{ViewProjectsWorkspaceParam: w.GetId()})
	}
	// The index: an open tab on a project's page goes back to it. The window did so on
	// this verb's ShowView until the tab became its whole effect.
	return d.showPageTab(ctx, uctx, a, tabProjs, map[string]string{})
}
