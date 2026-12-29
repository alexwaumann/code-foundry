package command

import (
	"context"

	"github.com/alexwaumann/code-foundry/internal/publicrecord"
)

// runIn is thread.move for a thread with a project: to another of its checkouts ("Run in…").
// The window's picker and an ask are for a thread with somewhere else to run (noMovePicker); the
// CLI may name any thread (the daemon refuses one with no other). The daemon moves a live thread
// (set_cwd) once it is idle at its prompt.
func runIn(ctx context.Context, b ThreadBackend, a Args) (Result, error) {
	for _, name := range []string{"workspace", "new-worktree", "base", "branch"} {
		if a.Given(name) {
			return Result{}, InvalidArg(name, "the thread has a project: it moves to another of its checkouts (project or worktree), and takes no %s", name)
		}
	}
	if a.String("project") == "" && a.Path("worktree") == "" {
		return Result{}, InvalidArg("project", "name the checkout: one of the thread's projects or a checkout path")
	}
	s, err := b.RunIn(ctx, a.String("thread"), a.String("project"), a.Path("worktree"))
	if err != nil {
		return Result{}, err
	}
	msg := "thread " + threadLabel(s) + " runs in " + s.GetWorktreePath()
	if p := s.GetPendingWorktreePath(); p != "" {
		msg = "thread " + threadLabel(s) + " moves to " + p + " once it is idle"
	}
	return Result{Message: msg, JSON: publicrecord.Thread(s)}, nil
}
