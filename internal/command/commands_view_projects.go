package command

import (
	"context"
	"reflect"
	"strings"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// WorkspaceLister lists the workspaces (internal/api's Workspace): workspace.open resolves its
// ref through it.
type WorkspaceLister interface {
	List(context.Context) ([]*v1.Workspace, error)
}

// The Projects tab's params on one page: the project's or the workspace's id, and with a project
// the checkout whose row takes the cursor once the page lists it. Whatever draws the tab clears
// that one then (pageLocation.ts), so that the same row can be asked for again. project.open
// opens the index and a project's page, workspace.open a workspace's.
const (
	ViewProjectsProjectParam   = "project"
	ViewProjectsWorkspaceParam = "workspace"
	ViewProjectsWorktreeParam  = "worktree"
)

// projectsCommand is project.open: the Projects tab's index, or one project's page with
// --project (the thread header's crumb opens its project this way); with --worktree too, its row
// is picked there. A workspace's page is workspace.open's.
func (d ViewDeps) projectsCommand() Command {
	return Command{
		Name: "project.open",
		Page: &PageAction{Changes: []string{"layout.get"}, Navigation: true},
		// What a page's project.open gives; the message says where the tab is.
		JSON:  reflect.TypeFor[pageapi.NavigationResult](),
		Title: "Show Projects",
		Description: "Show the Projects page, its tab in the current space: each project's worktrees and each workspace's members, with their git state and actions; " +
			"--project opens that project's page, and --worktree with it picks the worktree's row there. workspace.open opens a workspace's page.",
		Category: "View",
		// No default chord since the shell: cmd+shift+j is terminal.cycle.
		Args: []ArgSpec{
			notForPages(pageFocusArg),
			// No Context: without one, the palette and a pane's + show the index.
			{Name: ViewProjectsProjectParam, Type: String, ID: ProjectID, Description: "Open this project's page: " + ProjectRefHelp},
			{Name: ViewProjectsWorktreeParam, Type: Path, Description: "With --project: pick this worktree's row on the project's page"},
			notForPages(openPaneArg),
		},
		Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
			return asNavigation(uctx, a)(d.runProjectOpen(ctx, uctx, a))
		},
	}
}

func (d ViewDeps) runProjectOpen(ctx context.Context, uctx Context, a Args) (Result, error) {
	project := a.String(ViewProjectsProjectParam)
	switch {
	case a.Path(ViewProjectsWorktreeParam) != "" && project == "":
		return Result{}, InvalidArg(ViewProjectsWorktreeParam, "give --project with --worktree: the project whose page has its row")
	case project != "":
		params := map[string]string{ViewProjectsProjectParam: project}
		if wt := a.Path(ViewProjectsWorktreeParam); wt != "" {
			params[ViewProjectsWorktreeParam] = wt
		}
		return d.showPageTab(ctx, uctx, a, tabProjs, params)
	}
	// The index: an open tab on a project's or a workspace's page goes back to it. The empty
	// params replace the tab's, so a row that an earlier call asked for goes too.
	return d.showPageTab(ctx, uctx, a, tabProjs, map[string]string{})
}

// workspaceOpenCommand is workspace.open: a workspace's page, in the Projects tab of the space.
func (d ViewDeps) workspaceOpenCommand() Command {
	return Command{
		Name:  "workspace.open",
		Page:  &PageAction{Changes: []string{"layout.get"}, Navigation: true},
		JSON:  reflect.TypeFor[pageapi.NavigationResult](),
		Title: "Show Workspace",
		Description: "Show a workspace's page in the Projects tab of the current space: its projects, with their worktrees and threads, and its instructions. " +
			"project.open shows the list of all of them.",
		Category: "View",
		Args: []ArgSpec{
			notForPages(pageFocusArg),
			{Name: ViewProjectsWorkspaceParam, Type: String, Required: true, Positional: true, Context: ContextWorkspace, Pick: PickWorkspace,
				Description: "The workspace: its id or its name (default: the active workspace)"},
			notForPages(openPaneArg),
		},
		Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
			return asNavigation(uctx, a)(d.runWorkspaceOpen(ctx, uctx, a))
		},
	}
}

func (d ViewDeps) runWorkspaceOpen(ctx context.Context, uctx Context, a Args) (Result, error) {
	ref := strings.TrimSpace(a.String(ViewProjectsWorkspaceParam))
	if d.Workspaces == nil {
		return d.showPageTab(ctx, uctx, a, tabProjs, map[string]string{ViewProjectsWorkspaceParam: ref})
	}
	w, err := findWorkspace(ctx, d.Workspaces, ref)
	if err != nil {
		return Result{}, err
	}
	return d.showPageTab(ctx, uctx, a, tabProjs, map[string]string{ViewProjectsWorkspaceParam: w.GetId()})
}
