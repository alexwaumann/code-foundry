package command

import (
	"context"
	"fmt"
	"time"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/publicrecord"
)

// ProjectSetBackend backs thread.project.add and thread.project.remove.
type ProjectSetBackend interface {
	AddProject(ctx context.Context, id, project string) (*v1.Thread, error)
	RemoveProject(ctx context.Context, id, project string) (*v1.Thread, error)
}

// setChangeNote is how both commands end: what a live Claude does, and the workspace a
// thread left, "<name> (<id>)".
func setChangeNote(before string, s *v1.Thread) string {
	msg := ""
	if before != "" && s.GetWorkspaceId() == "" {
		msg = "; it no longer follows workspace " + before + " (thread edit --workspace has it follow one again)"
	}
	if s.GetState() == v1.ThreadState_THREAD_STATE_CONNECTED {
		msg += "; Claude restarts for it once idle, resuming the conversation"
	}
	return msg
}

// projectCount is "1 project", "3 projects".
func projectCount(n int) string {
	if n == 1 {
		return "1 project"
	}
	return fmt.Sprintf("%d projects", n)
}

// threadWorkspaceOf is thread id's workspace reference before a change, as "<name>
// (<id>)" (the id alone when the name is not known), "" when it has none or cannot be
// read (the message then leaves the workspace out).
func threadWorkspaceOf(ctx context.Context, b ThreadBackend, id string) string {
	res, err := b.Checkouts(ctx, id, "")
	if err != nil || res.WorkspaceID == "" {
		return ""
	}
	if name := res.WorkspaceName; name != "" {
		return name + " (" + res.WorkspaceID + ")"
	}
	return res.WorkspaceID
}

// threadProjectAdd is thread.project.add: a project joins a thread's set, with a
// checkout placed as thread new places one. Its message names the project as the user knows
// it, also when the call gave its id.
func threadProjectAdd(r *Registry, b ThreadBackend) Command {
	return Command{
		Name: "thread.project.add",
		Page: &PageAction{
			Changes: []string{"thread.list", "thread.read", "undo.list", "worktree.list"},
			// Its checkout as worktree.new.
			Takes: 6 * time.Minute,
		},
		JSON:        threadRecord,
		Title:       "Add Project to Thread",
		Description: "Add a project to a thread (in worktree mode a worktree on its branch). It leaves its workspace; Claude restarts when idle.",
		Category:    "Thread",
		Args: []ArgSpec{
			picked(threadArg(), PickThread),
			{Name: "project", Type: String, Required: true, Positional: true, Description: "Project id or name"},
		},
		When: hasThread,
		// Taking it out again leaves a worktree that the add made on disk, as thread.project.remove does.
		Undo: threadUndo(b, projectUndoLabel(r, b, true)),
		Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
			ctx, err := undoingThread(ctx)
			if err != nil {
				return Result{}, err
			}
			before := threadWorkspaceOf(ctx, b, a.String("thread"))
			s, err := b.AddProject(ctx, a.String("thread"), a.String("project"))
			if err != nil {
				return Result{}, err
			}
			msg := fmt.Sprintf("added %s to thread %s (%s)", r.projectNamer(ctx)(a.String("project")), threadLabel(s), projectCount(len(s.GetProjectIds())))
			return Result{Message: msg + setChangeNote(before, s), JSON: publicrecord.Thread(s)}, nil
		},
	}
}

// threadProjectRemove is thread.project.remove: a member that is not the cwd's leaves
// the set; its checkout stays on disk, uncommitted work and all.
func threadProjectRemove(r *Registry, b ThreadBackend) Command {
	return Command{
		Name:        "thread.project.remove",
		Page:        &PageAction{Changes: []string{"thread.list", "thread.read", "undo.list", "worktree.list"}},
		JSON:        threadRecord,
		Title:       "Remove Project from Thread",
		Description: "Remove a project (not the cwd's) from a thread; its checkout stays. As add, it leaves its workspace.",
		Category:    "Thread",
		Args: []ArgSpec{
			picked(threadArg(), PickThread),
			{Name: "project", Type: String, Required: true, Positional: true, Description: "Project id or name"},
		},
		// Asks nothing: the checkout stays on disk with its work, and thread.project.add puts the
		// project back on the same checkout.
		When: hasThread,
		Undo: threadUndo(b, projectUndoLabel(r, b, false)),
		Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
			ctx, err := undoingThread(ctx)
			if err != nil {
				return Result{}, err
			}
			before := threadWorkspaceOf(ctx, b, a.String("thread"))
			s, err := b.RemoveProject(ctx, a.String("thread"), a.String("project"))
			if err != nil {
				return Result{}, err
			}
			msg := fmt.Sprintf("removed %s from thread %s (%s); its checkout stays on disk", r.projectNamer(ctx)(a.String("project")), threadLabel(s), projectCount(len(s.GetProjectIds())))
			return Result{Message: msg + setChangeNote(before, s), JSON: publicrecord.Thread(s)}, nil
		},
	}
}
