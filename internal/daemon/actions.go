package daemon

import (
	"context"
	"errors"
	"io/fs"
	"log/slog"
	"os"
	"slices"
	"sync"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/store/action"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

// actionRuns is the part of the action store the cleanup drives. *action.Manager
// implements it.
type actionRuns interface {
	Snapshot() *action.Snapshot
	ProjectRemoved(ctx context.Context, projectID string)
	KillRuns(match func(action.Run) bool) int
}

// startActionCleanup keeps actions in step with their owners, like the shell reaper
// does for terminals (which also covers action runs in a terminal, kind=action):
//
//   - a project is unregistered (project.ProjectRemoved): its actions are forgotten (the
//     database cascades) and its runs killed and forgotten;
//   - a thread is removed (thread.Removed) or archived (thread.Updated with archived): its
//     background runs are killed, as its action terminals are by the thread store. A
//     snooze kills nothing: it only hides the thread (docs/notes/snooze-without-teardown.md);
//   - a worktree's directory is removed (project.WorktreeRemoved, directory gone): the
//     background runs in it are killed.
//
// When events were dropped, what projects and threads say now takes their place. The
// returned func stops it.
func startActionCleanup(ctx context.Context, log *slog.Logger, runs actionRuns, projects func() *project.Snapshot, threads func() *thread.Snapshot, b *bus.Bus) func() {
	return startActionCleanupWith(ctx, log, runs, projects, threads, b, func(path string) bool {
		_, err := os.Stat(path)
		return errors.Is(err, fs.ErrNotExist)
	})
}

func startActionCleanupWith(ctx context.Context, log *slog.Logger, runs actionRuns, projects func() *project.Snapshot, threads func() *thread.Snapshot, b *bus.Bus, dirGone func(string) bool) func() {
	ctx, cancel := context.WithCancel(ctx)
	projectEvents := bus.Subscribe[project.Event](b, 256)
	threadListEvents := bus.Subscribe[thread.Event](b, 256)
	var wg sync.WaitGroup
	wg.Go(func() {
		defer projectEvents.Close()
		defer threadListEvents.Close()
		kill := func(why string, match func(action.Run) bool) {
			if n := runs.KillRuns(match); n > 0 {
				log.Info("killed background action runs", "why", why, "count", n)
			}
		}
		for {
			select {
			case <-ctx.Done():
				return
			case ev := <-projectEvents.C():
				if projectEvents.Missed() {
					have := runs.Snapshot()
					for _, id := range unregisteredOwners(have, projects()) {
						runs.ProjectRemoved(ctx, id)
					}
					if gone := goneWorktrees(have, dirGone); len(gone) > 0 {
						kill("worktree removed", func(r action.Run) bool { return slices.Contains(gone, r.Worktree) })
					}
					continue
				}
				switch e := ev.(type) {
				case project.ProjectRemoved:
					runs.ProjectRemoved(ctx, e.ID)
				case project.WorktreeRemoved:
					if dirGone(e.Path) {
						kill("worktree removed", func(r action.Run) bool { return r.Worktree == e.Path })
					}
				}
			case ev := <-threadListEvents.C():
				if threadListEvents.Missed() {
					// The threads are asked for a run the store already has, so a thread made
					// since is never taken for a removed one.
					kill("thread removed or archived", func(r action.Run) bool {
						if r.ThreadID == "" {
							return false
						}
						t, ok := threads().Thread(r.ThreadID)
						return !ok || !t.ArchivedAt.IsZero()
					})
					continue
				}
				switch e := ev.(type) {
				case thread.Removed:
					kill("thread removed", func(r action.Run) bool { return r.ThreadID == e.ID })
				case thread.Updated:
					if id := e.Thread.ID; !e.Thread.ArchivedAt.IsZero() {
						kill("thread archived", func(r action.Run) bool { return r.ThreadID == id })
					}
				}
			}
		}
	})
	return func() {
		cancel()
		wg.Wait()
	}
}

// unregisteredOwners are the projects of any action or run in have that projects does not
// have, each once.
func unregisteredOwners(have *action.Snapshot, projects *project.Snapshot) []string {
	if have == nil || projects == nil {
		return nil
	}
	var out []string
	add := func(id string) {
		if _, ok := projects.Project(id); !ok && id != "" && !slices.Contains(out, id) {
			out = append(out, id)
		}
	}
	for _, a := range have.Actions {
		add(a.ProjectID)
	}
	for _, r := range have.Runs {
		add(r.ProjectID)
	}
	return out
}

// goneWorktrees are the directories of the runs in have that still run and whose directory
// is gone, each once.
func goneWorktrees(have *action.Snapshot, dirGone func(string) bool) []string {
	if have == nil {
		return nil
	}
	var out []string
	for _, r := range have.Runs {
		if !r.Finished() && !slices.Contains(out, r.Worktree) && dirGone(r.Worktree) {
			out = append(out, r.Worktree)
		}
	}
	return out
}
