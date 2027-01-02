package command

import (
	"context"
	"fmt"
	"strings"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/publicrecord"
)

// threadMove is thread.move: take a thread without a project into a project or a workspace,
// or move a thread with one to another of its checkouts; which of
// the two is the thread's own state. The placement flags of the first are thread.new's:
// new-worktree (a new branch, or branch for an existing one, from base), new-worktree=false
// (the project's folder), worktree (an existing checkout); none of them leaves it to
// threads.default_worktree. No base-from-origin (the setting applies; the guide has no room).
// With ask the window opens the picker that fits the thread (the palette's Move Thread… and Run
// Thread In…), and the caller gets the move that the user makes there.
func threadMove(r *Registry, b ThreadBackend, e Emitter) Command {
	return Command{
		Name:  "thread.move",
		Page:  &PageAction{Changes: []string{"thread.list", "thread.read", "worktree.list"}},
		JSON:  threadRecord,
		Title: "Move Thread to a Project or Workspace…",
		// The palette's row, which the window opens its picker for (keys/bindings.ts), offered only
		// where the window has one for the thread.
		DynamicTitle: func(c Context) string {
			if c.ActiveProjectID != "" || c.ActiveWorkspaceID != "" {
				return "Run Thread In…"
			}
			return ""
		},
		Description: "Move a thread without a project into a project or workspace, placed as thread new places one; it is renamed from its conversation. " +
			"A thread with a project moves to another of its checkouts (worktree list) once it is idle at its prompt (at once when Claude is not running).",
		Category: "Thread",
		Dialog:   movePicker(b),
		Args: []ArgSpec{
			{Name: "project", Type: String, Positional: true, Description: "Project or workspace; for a thread with a project, one of its projects (id or name)"},
			picked(threadArg(), PickThread),
			{Name: "workspace", Type: String, Description: "Workspace id or name (a thread without a project); project is then where it runs (workspace: its folder)"},
			{Name: "worktree", Type: Path, Description: "An existing checkout to run in; for a thread with a project, one of its checkout paths"},
			{Name: "new-worktree", Type: Bool, Description: "New worktree, branch named from the conversation; =false: the project's folder (default: threads.default_worktree)"},
			{Name: "base", Type: String, Description: "As thread new's"},
			{Name: "branch", Type: String, Description: "As thread new's"},
		},
		When: hasThread,
		Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
			id := a.String("thread")
			s, err := b.Get(ctx, id, false)
			if err != nil {
				return Result{}, err
			}
			if s.GetProjectId() != "" || s.GetWorkspaceId() != "" {
				return runIn(ctx, b, a)
			}
			req, err := r.moveRequest(ctx, a)
			if err != nil {
				return Result{}, err
			}
			res, err := b.Move(ctx, req)
			if to := strings.TrimSpace(a.String("project")); err != nil && connect.CodeOf(err) == connect.CodeNotFound &&
				req.WorkspaceID == "" && to != "" && !strings.Contains(err.Error(), "thread") {
				// No project answers to it: a workspace (the daemon resolves workspace names).
				req.ProjectID, req.WorkspaceID = "", to
				if res, err = b.Move(ctx, req); connect.CodeOf(err) == connect.CodeNotFound && !strings.Contains(err.Error(), "thread") {
					return Result{}, connect.NewError(connect.CodeNotFound, fmt.Errorf("no project or workspace %q (code-foundry project list, workspace list)", to))
				}
			}
			if err != nil {
				return Result{}, err
			}
			return Result{Message: movedMessage(res, r.projectNamer(ctx)), JSON: publicrecord.Thread(res.Thread), Warnings: res.Hints}, nil
		},
	}
}

// movePicker is thread.move's dialog. Its params are the thread, and the project its filter
// starts with. A thread that the window shows no picker for is refused here with the reason,
// rather than heard as a picker that the user closed.
func movePicker(b ThreadBackend) *AppDialog {
	dlg := &AppDialog{View: ViewThreadMove, Name: "the move picker", Shows: "thread.list"}
	dlg.Params = func(ctx context.Context, _ Context, a Args) (map[string]string, error) {
		id := a.String("thread")
		if id == "" {
			return nil, InvalidArg("thread", "name the thread whose picker opens")
		}
		if err := notInDialog(a, dlg, "workspace", "worktree", "new-worktree", "base", "branch"); err != nil {
			return nil, err
		}
		s, err := b.Get(ctx, id, false)
		if err != nil {
			return nil, err
		}
		if why := noMovePicker(s); why != "" {
			return nil, connect.NewError(connect.CodeFailedPrecondition, fmt.Errorf("thread %s %s, so the app shows no move picker for it", threadLabel(s), why))
		}
		return givenParams(a, map[string]string{}, "thread", "project"), nil
	}
	return dlg
}

// noMovePicker is why the window offers s no picker (lib/move.ts canMove, lib/threadRow.ts
// canRunElsewhere), as thread.move would refuse it: "" when it offers one.
func noMovePicker(s *v1.Thread) string {
	places := len(s.GetProjectIds())
	if s.GetWorkspaceId() != "" {
		places++
	}
	su := s.GetSetup()
	switch {
	case su != nil && su.GetPhase() != v1.ThreadSetupPhase_THREAD_SETUP_PHASE_DONE:
		return "has not finished its setup"
	case places == 1:
		return "has nowhere else to run"
	case places > 1:
		return ""
	case s.GetArchivedAt() != nil:
		return "is archived"
	case s.GetKind() == v1.ThreadKind_THREAD_KIND_RESIDENT:
		return "is a resident thread"
	case s.GetTranscriptMissing():
		return "has lost its conversation"
	case s.GetPendingMove() != nil:
		return "is moving already"
	}
	return ""
}

// moveRequest is thread.move's request for a thread without a project: project is the
// project (Run tries it as a workspace when no project answers to it), or with workspace the
// primary.
func (r *Registry) moveRequest(ctx context.Context, a Args) (MoveThreadParams, error) {
	req := MoveThreadParams{ID: a.String("thread"), WorkspaceID: a.String("workspace"), WorktreePath: a.Path("worktree")}
	if to := strings.TrimSpace(a.String("project")); to != "" {
		switch {
		case req.WorkspaceID != "":
			req.ProjectID = to // the workspace's primary
		default:
			// A project's name or path becomes its id; anything else goes as it is, and a
			// project the daemon does not know is tried as a workspace (Run).
			req.ProjectID = to
			if res := r.refResolver(ProjectID); res != nil {
				id, err := res(ctx, "project", to)
				if err != nil {
					return MoveThreadParams{}, err
				}
				req.ProjectID = id
			}
		}
	}
	if req.ProjectID == "" && req.WorkspaceID == "" && req.WorktreePath == "" {
		return MoveThreadParams{}, InvalidArg("project", "name the project or workspace to move the thread to")
	}
	switch {
	case a.Bool("new-worktree"):
		req.NewWorktree = &v1.NewWorktree{BaseRef: a.String("base"), Branch: a.String("branch")}
	case a.String("base") != "":
		return MoveThreadParams{}, InvalidArg("base", "--base only applies with --new-worktree")
	case a.String("branch") != "":
		return MoveThreadParams{}, InvalidArg("branch", "--branch only applies with --new-worktree")
	case a.Given("new-worktree"):
		req.CheckoutMode = true // =false: the project's folder
	}
	return req, nil
}

// movedMessage is what thread.move says: where the thread runs now and in what
// checkout, or where it goes once its turn ends.
func movedMessage(res *MoveThreadResult, name func(string) string) string {
	s := res.Thread
	if mv := s.GetPendingMove(); mv != nil {
		return "thread " + threadLabel(s) + " moves to " + mv.GetWorktreePath() + " once its turn ends"
	}
	msg := "moved thread " + threadLabel(s) + " to "
	if s.GetWorkspaceId() != "" {
		msg += "workspace " + s.GetWorkspaceId() + ", "
	} else if s.GetProjectId() != "" {
		msg += name(s.GetProjectId()) + ", "
	}
	msg += "in " + s.GetWorktreePath()
	switch {
	case res.MadeWorktree && res.MadeBranch && s.GetBaseRef() != "":
		msg += " (new worktree on " + s.GetBranch() + " from " + s.GetBaseRef() + ")"
	case res.MadeWorktree:
		msg += " (new worktree on existing branch " + s.GetBranch() + ")"
	case res.ExistingWorktree && res.SharedWith != "":
		msg += " (worktree on " + s.GetBranch() + ", shared with " + res.SharedWith + ")"
	case res.ExistingWorktree:
		msg += " (existing worktree on " + s.GetBranch() + ")"
	}
	return msg
}
