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

// DeletedBranch is git.branch.delete's --json.
type DeletedBranch struct {
	Branch string `json:"branch"`
	Local  bool   `json:"local" doc:"The branch was here, and is deleted."`
	Remote bool   `json:"remote" doc:"With --remote: origin had it, and it is deleted there."`
}

// WorktreeCleanup is worktree.cleanup's --json.
type WorktreeCleanup struct {
	ProjectID string            `json:"projectId"`
	Removed   []CleanedWorktree `json:"removed" doc:"In the project's order. Those that stay are not listed."`
}

// CleanupKind is why a cleanup could remove a checkout.
type CleanupKind string

func (CleanupKind) Values() []string { return []string{"merged", "squash-merged", "no-commits"} }

// CleanedWorktree is a checkout that a cleanup removed.
type CleanedWorktree struct {
	Path   string      `json:"path"`
	Branch string      `json:"branch,omitempty"`
	Kind   CleanupKind `json:"kind,omitempty" doc:"merged: its branch is in origin's default branch. squash-merged: a rebased or squash-merged copy of its changes is. no-commits: none since it was made. Left out for another reason, such as an archived thread's checkout."`
	Reason string      `json:"reason" doc:"Why it could go, for people to read."`
}

// worktreeCleanupOf is res as worktree.cleanup prints it.
func worktreeCleanupOf(res *v1.CleanupWorktreesResponse) WorktreeCleanup {
	out := WorktreeCleanup{ProjectID: res.GetProjectId(), Removed: []CleanedWorktree{}}
	for _, rm := range res.GetRemoved() {
		out.Removed = append(out.Removed, CleanedWorktree{
			Path: rm.GetWorktree().GetPath(), Branch: rm.GetWorktree().GetBranch(),
			Kind: CleanupKind(publicvalue.Of(rm.GetKind())), Reason: rm.GetReason(),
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

// ActionRunOutcome is the --json of action.run and action.stop: the run as action.runs has it,
// and with action.run --wait what a run in the background printed.
type ActionRunOutcome struct {
	pageapi.ActionRun
	Output    string `json:"output,omitempty" doc:"With action.run --wait, of a run in the background: its last 64 KiB, stdout and stderr together. action.output reads it in parts."`
	Truncated bool   `json:"truncated,omitempty" doc:"output is only the end of what it printed."`
}

// actionRunJSON is the --json of action.run and action.stop.
var actionRunJSON = reflect.TypeFor[ActionRunOutcome]()

// actionRunResult is run id: msg, and the run as action.runs has it now.
func actionRunResult(ctx context.Context, r *Registry, msg, id string) (Result, error) {
	return changed(ctx, r, Result{Message: msg}, "action.runs", pageapi.ActionRunsArgs{Run: id},
		func(l pageapi.ActionRunsResult) any {
			return ActionRunOutcome{ActionRun: append(l.Items, pageapi.ActionRun{})[0]}
		}), nil
}

// terminalJSON is the --json of a verb that starts a terminal: the terminal as terminal.list has it.
var terminalJSON = reflect.TypeFor[pageapi.Terminal]()

// terminalResult is terminal id: msg, and the terminal as terminal.list has it now.
func terminalResult(ctx context.Context, r *Registry, msg, id string) (Result, error) {
	return changed(ctx, r, Result{Message: msg}, "terminal.list", pageapi.TerminalListArgs{Terminal: id},
		func(l pageapi.TerminalListResult) any { return append(l.Items, pageapi.Terminal{})[0] }), nil
}
