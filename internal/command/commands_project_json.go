package command

import (
	"context"
	"reflect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/publicvalue"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// projectJSON is the --json of a verb that makes or changes one project: the project as
// project.get has it.
var projectJSON = reflect.TypeFor[pageapi.ProjectSummary]()

// projectResult is a change to project id: msg, and the project as project.get has it now.
func projectResult(ctx context.Context, r *Registry, msg, id string) (Result, error) {
	p, err := readOperation[pageapi.ProjectSummary](ctx, r, "project.get", pageapi.ProjectGetArgs{ID: id})
	if err != nil {
		return Result{}, err
	}
	return Result{Message: msg, JSON: p}, nil
}

// worktreeJSON is the --json of a verb that makes a checkout: the checkout as git.worktree has it.
var worktreeJSON = reflect.TypeFor[pageapi.Worktree]()

// worktreeResult is the checkout path of project: msg, and the checkout as git.worktree has it.
func worktreeResult(ctx context.Context, r *Registry, msg, project, path string) (Result, error) {
	wt, err := readOperation[pageapi.Worktree](ctx, r, "git.worktree", pageapi.CheckoutTarget{Project: project, Worktree: path})
	if err != nil {
		return Result{}, err
	}
	return Result{Message: msg, JSON: wt}, nil
}

// DeletedBranch is project.branch.delete's --json.
type DeletedBranch struct {
	Branch string `json:"branch"`
	Local  bool   `json:"local" doc:"The branch was here, and is deleted."`
	Remote bool   `json:"remote" doc:"With --remote: origin had it, and it is deleted there."`
}

// WorktreeCleanup is project.worktree.cleanup's --json.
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

// worktreeCleanupOf is res as project.worktree.cleanup prints it.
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
// workspace.get has it.
var workspaceJSON = reflect.TypeFor[pageapi.WorkspaceSummary]()

// workspaceResult is a change to workspace id: msg, and the workspace as workspace.get has it now.
func workspaceResult(ctx context.Context, r *Registry, msg, id string) (Result, error) {
	w, err := readOperation[pageapi.WorkspaceSummary](ctx, r, "workspace.get", pageapi.WorkspaceGetArgs{ID: id})
	if err != nil {
		return Result{}, err
	}
	return Result{Message: msg, JSON: w}, nil
}

// actionJSON is the --json of a verb that makes or changes an action: the action as action.get
// has it.
var actionJSON = reflect.TypeFor[pageapi.ProjectAction]()

// actionResult is a change to action id: msg, and the action as action.get has it now.
func actionResult(ctx context.Context, r *Registry, msg, id string) (Result, error) {
	act, err := readOperation[pageapi.ProjectAction](ctx, r, "action.get", pageapi.ActionTarget{ID: id})
	if err != nil {
		return Result{}, err
	}
	return Result{Message: msg, JSON: act}, nil
}

// ActionRunOutcome is the --json of action.run, action.wait and action.stop: the run as
// action.run.get has it, and with action.wait what a run in the background printed.
type ActionRunOutcome struct {
	pageapi.ActionRun
	Output    string `json:"output,omitempty" doc:"With action.wait, of a run in the background: its last 64 KiB, stdout and stderr together. action.run.output reads it in parts."`
	Truncated bool   `json:"truncated,omitempty" doc:"output is only the end of what it printed."`
}

// actionRunJSON is the --json of action.run, action.wait and action.stop.
var actionRunJSON = reflect.TypeFor[ActionRunOutcome]()

// actionRunResult is run id: msg, and the run as action.run.get has it now.
func actionRunResult(ctx context.Context, r *Registry, msg, id string) (Result, error) {
	run, err := readOperation[pageapi.ActionRun](ctx, r, "action.run.get", pageapi.ActionRunTarget{ID: id})
	if err != nil {
		return Result{}, err
	}
	return Result{Message: msg, JSON: ActionRunOutcome{ActionRun: run}}, nil
}

// terminalJSON is the --json of a verb that starts a terminal: the terminal as terminal.get has it.
var terminalJSON = reflect.TypeFor[pageapi.Terminal]()

// terminalResult is terminal id: msg, and the terminal as terminal.get has it now.
func terminalResult(ctx context.Context, r *Registry, msg, id string) (Result, error) {
	t, err := readOperation[pageapi.Terminal](ctx, r, "terminal.get", pageapi.TerminalTarget{ID: id})
	if err != nil {
		return Result{}, err
	}
	return Result{Message: msg, JSON: t}, nil
}
