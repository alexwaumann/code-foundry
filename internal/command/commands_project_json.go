package command

import (
	"context"
	"reflect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/publicrecord"
	"github.com/alexwaumann/code-foundry/internal/publicvalue"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// projectJSON is the --json of a verb that makes or changes one project: the project as
// project.list has it.
var projectJSON = reflect.TypeFor[pageapi.ProjectSummary]()

// projectResult is a change to project p: msg, and the project as the change answered it, the
// record project.list gives.
func projectResult(msg string, p *v1.Project) (Result, error) {
	return Result{Message: msg, JSON: publicrecord.Project(p)}, nil
}

// worktreeJSON is the --json of a verb that makes a checkout: the checkout as worktree.list has it.
var worktreeJSON = reflect.TypeFor[pageapi.Worktree]()

// worktreeResult is the checkout path of project: msg, and the checkout as worktree.list has it.
func worktreeResult(ctx context.Context, r *Registry, msg, project, path string) (Result, error) {
	return changed(ctx, r, Result{Message: msg}, "worktree.list", pageapi.WorktreeListArgs{Project: project, Worktree: path},
		func(l pageapi.WorktreeListResult) any {
			if len(l.Items) == 0 {
				return nil
			}
			return l.Items[0]
		}), nil
}

// worktreeCleanupOf is res as worktree.cleanup prints it.
func worktreeCleanupOf(res *v1.CleanupWorktreesResponse) pageapi.CleanedWorktrees {
	return pageapi.CleanedWorktrees{ProjectID: res.GetProjectId(), Removed: CleanedWorktrees(res)}
}

// CleanedWorktrees are the checkouts a cleanup removed, or a dry run would (worktree.cleanable).
func CleanedWorktrees(res *v1.CleanupWorktreesResponse) []pageapi.CleanedWorktree {
	out := []pageapi.CleanedWorktree{}
	for _, rm := range res.GetRemoved() {
		out = append(out, pageapi.CleanedWorktree{
			Path: rm.GetWorktree().GetPath(), Branch: rm.GetWorktree().GetBranch(), Base: rm.GetWorktree().GetStatus().GetBaseRef(),
			Kind: pageapi.CleanupKind(publicvalue.Of(rm.GetKind())), Reason: rm.GetReason(),
		})
	}
	return out
}

// workspaceJSON is the --json of a verb that makes or changes one workspace: the workspace as
// workspace.list has it.
var workspaceJSON = reflect.TypeFor[pageapi.WorkspaceSummary]()

// workspaceResult is a change to workspace w: msg, and the workspace as the change answered it,
// the record workspace.list gives.
func workspaceResult(msg string, w *v1.Workspace) (Result, error) {
	return Result{Message: msg, JSON: publicrecord.Workspace(w)}, nil
}

// actionJSON is the --json of a verb that makes or changes an action: the action as action.list
// has it.
var actionJSON = reflect.TypeFor[pageapi.ProjectAction]()

// actionResult is a change to action id: msg, and the action as action.list has it now.
func actionResult(ctx context.Context, r *Registry, msg, id string) (Result, error) {
	return changed(ctx, r, Result{Message: msg}, "action.list", pageapi.ActionListArgs{Action: id},
		func(l pageapi.ActionListResult) any { return append(l.Items, pageapi.ProjectAction{})[0] }), nil
}

// actionRunJSON is the --json of action.run and action.stop.
var actionRunJSON = reflect.TypeFor[pageapi.ActionRunOutcome]()

// actionRunResult is run id: msg, and the run as action.runs has it now.
func actionRunResult(ctx context.Context, r *Registry, msg, id string) (Result, error) {
	return changed(ctx, r, Result{Message: msg}, "action.runs", pageapi.ActionRunsArgs{Run: id},
		func(l pageapi.ActionRunsResult) any {
			return pageapi.ActionRunOutcome{ActionRun: append(l.Items, pageapi.ActionRun{})[0]}
		}), nil
}

// terminalJSON is the --json of a verb that starts a terminal: the terminal as terminal.list has it.
var terminalJSON = reflect.TypeFor[pageapi.Terminal]()

// terminalResult is terminal id: msg, and the terminal as terminal.list has it now.
func terminalResult(ctx context.Context, r *Registry, msg, id string) (Result, error) {
	return changed(ctx, r, Result{Message: msg}, "terminal.list", pageapi.TerminalListArgs{Terminal: id},
		func(l pageapi.TerminalListResult) any { return append(l.Items, pageapi.Terminal{})[0] }), nil
}
