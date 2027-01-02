package daemon

import (
	"context"
	"errors"
	"log/slog"
	"path/filepath"
	"sync"
	"time"

	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/internal/store/terminal"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

// Cleanup on archive. When a thread is archived, each of its worktree-mode checkouts
// (thread.Checkout.WorktreeMode: any member that has git, at the path the thread records,
// whatever it has checked out; never a main checkout) goes at once when the app made it,
// its status is clean with no operation in progress (project.ArchivedVerdict), no other
// thread that is not archived has it as a checkout or its cwd, and no terminal is open in
// it (cleanupHold). Never its branch. Runs in the background, after the archive. A
// removed thread's go the same way, after the removal (Options.Removed): the abandoned
// sweep (cleanup.go) stays the backstop for what neither reaches.

// archiveCleanupTimeout bounds one archived or removed thread's cleanup (a refresh per
// member).
const archiveCleanupTimeout = 2 * time.Minute

// archiveCleaner removes archived and removed threads' worktree-mode worktrees.
type archiveCleaner struct {
	log       *slog.Logger
	projects  project.CleanupStore
	checkouts func(thread.Thread) []thread.Checkout
	threads   func() *thread.Snapshot
	terminals func() []terminal.Terminal
	// remember records a worktree's HEAD for its threads right before it goes
	// (beforeRemoval); nil: nothing.
	remember func(project.Worktree)
	// held are the worktrees that undos hold (undo_holds.go); nil: none.
	held *undoHolds
	// unregistered finishes a worktree of a project that is no longer registered
	// (project.Git.FinishUnregistered); nil: such a worktree stays.
	unregistered func(ctx context.Context, projectID, path string, hold func(string) string, removing func(context.Context, project.Worktree)) project.RemovedWorktree
	// pathLocks serialize cleanups of one worktree path (cleanOne): path -> *sync.Mutex.
	pathLocks sync.Map
	wg        sync.WaitGroup
	ctx       context.Context
	cancel    context.CancelFunc
}

// stop cancels the cleanups running now and waits for them.
func (c *archiveCleaner) stop() {
	c.cancel()
	c.wg.Wait()
}

// archived is thread.Options.Archived: it starts t's cleanup and returns at once.
func (c *archiveCleaner) archived(t thread.Thread) { c.start(t, "archived") }

// removed is thread.Options.Removed: the same for a thread just removed (t as it was;
// it is no longer in the snapshot, so it holds nothing itself).
func (c *archiveCleaner) removed(t thread.Thread) { c.start(t, "removed") }

// start runs t's cleanup in the background; cause ("archived", "removed") goes in the log.
func (c *archiveCleaner) start(t thread.Thread, cause string) {
	c.wg.Add(1)
	go func() {
		defer c.wg.Done()
		ctx, cancel := context.WithTimeout(c.ctx, archiveCleanupTimeout)
		defer cancel()
		c.clean(ctx, t, cause)
	}()
}

// clean removes t's worktree-mode worktrees that nothing else holds. A checkout of a project
// that is no longer registered has no worktree mode (it has no git to go by), and no cleanup
// of a project reaches it: one that a worktree-mode thread recorded goes by its path
// (cleanUnregistered), so that a worktree held past its project's removal, such as by an
// archive's undo, does not stay for good.
//
// t's own archive's undo, if any, holds nothing here: it is the one that ends
// (thread.Manager.FinishArchived), as a part that undo.run dropped ends while the rest of its
// undo is still taken back.
func (c *archiveCleaner) clean(ctx context.Context, t thread.Thread, cause string) {
	for _, co := range c.checkouts(t) {
		switch {
		case !archiveCleans(t, co):
		case co.Registered:
			c.cleanOne(ctx, cause, "thread", t.ID, co.ProjectID, co.Path, ownArchive(t.ID))
		default:
			c.cleanUnregistered(ctx, cause, "thread", t.ID, co.ProjectID, co.Path, ownArchive(t.ID))
		}
	}
}

// archiveCleans reports whether the cleanup after t's archive reaches its checkout co (clean):
// a worktree-mode one, or one that t made and recorded in a project that is no longer
// registered. An archive's undo holds the same (archiveHolds).
func archiveCleans(t thread.Thread, co thread.Checkout) bool {
	switch {
	case co.Missing || co.Path == "":
		return false
	case co.Registered:
		return co.WorktreeMode
	default:
		return co.Recorded && t.CreatedWorktree && t.Branch != ""
	}
}

// cleanUnregistered is cleanOne for a worktree of a project that is no longer registered: it
// goes by the same rules where the app made it for that project, and stays while anything
// holds it, a removal's undo among them (project.Git.FinishUnregistered).
func (c *archiveCleaner) cleanUnregistered(ctx context.Context, cause, by, id, projectID, path string, skip ...holdPart) {
	if c.unregistered == nil {
		return
	}
	v, _ := c.pathLocks.LoadOrStore(filepath.Clean(path), &sync.Mutex{})
	mu := v.(*sync.Mutex)
	mu.Lock()
	defer mu.Unlock()
	res := c.unregistered(ctx, projectID, path,
		func(path string) string {
			return cleanupHold(path, c.holders(skip...), c.terminals())
		},
		beforeRemoval(c.log, func(w project.Worktree) {
			if c.remember != nil {
				c.remember(w)
			}
		}))
	if res.Removed {
		c.log.Info("worktree of a removed project removed (its branch stays)", by, id, "cause", cause, "project", projectID, "path", path)
		return
	}
	c.log.Debug("worktree of a removed project kept", by, id, "cause", cause, "project", projectID, "path", path, "reason", res.Reason)
}

// cleanOne runs the archived verdict on one worktree (cause is "archived", "removed" or
// "unregistering", by "thread" or "project", id its id, for the log). Cleanups of one
// path run one at a time: threads archived
// together that share a worktree each start one, and the later ones find it no longer
// listed (NotFound after Cleanup's refresh) instead of failing on a worktree git just
// removed.
func (c *archiveCleaner) cleanOne(ctx context.Context, cause, by, id, projectID, path string, skip ...holdPart) {
	v, _ := c.pathLocks.LoadOrStore(filepath.Clean(path), &sync.Mutex{})
	mu := v.(*sync.Mutex)
	mu.Lock()
	defer mu.Unlock()
	res, err := project.Cleanup(ctx, c.projects, project.CleanupOptions{
		ProjectID: projectID, Path: path, Verdict: project.ArchivedVerdict,
		Hold: func(w project.Worktree) string {
			return cleanupHold(w.Path, c.holders(skip...), c.terminals())
		},
		Removing: beforeRemoval(c.log, func(w project.Worktree) {
			if c.remember != nil {
				c.remember(w)
			}
		}),
	})
	switch {
	case errors.Is(err, project.ErrNotFound):
		c.log.Debug("worktree already removed", by, id, "cause", cause, "project", projectID, "path", path)
	case err != nil:
		c.log.Warn("worktree not cleaned up", by, id, "cause", cause, "project", projectID, "path", path, "err", err)
	case len(res.Removed) > 0:
		c.log.Info("worktree removed (its branch stays)", by, id, "cause", cause, "project", projectID, "path", path)
	case len(res.Skipped) > 0:
		c.log.Info("worktree kept", by, id, "cause", cause, "project", projectID, "path", path, "reason", res.Skipped[0].Reason)
	}
}

// holders are the threads that keep worktrees from the cleanup: those that are not archived,
// then the worktrees that undos hold (undoHolds), but for the holds of the parts skip.
func (c *archiveCleaner) holders(skip ...holdPart) []holder {
	return append(checkoutThreads(c.threads(), c.checkouts), c.held.holders(skip...)...)
}

// unregistering is what a project's removal without an undo does before it unregisters the
// project (projectRemoval.cleanNow): the worktrees Code Foundry made for it that no
// thread that is not archived uses go through the archived verdict, as an archive's do
// (clean: removed; never a branch), since nothing removes them once the project is gone.
// Synchronous, bounded by archiveCleanupTimeout.
func (c *archiveCleaner) unregistering(ctx context.Context, projectID string) {
	r, ok := c.projects.Snapshot().Project(projectID)
	if !ok || !r.Git {
		return
	}
	ctx, cancel := context.WithTimeout(ctx, archiveCleanupTimeout)
	defer cancel()
	for _, w := range r.Worktrees {
		if w.IsMain || !w.Managed {
			continue
		}
		c.cleanOne(ctx, "unregistering", "project", projectID, projectID, w.Path)
	}
}

// checkoutThreads is worktreeThreads with every checkout of each thread that is not
// archived (checkouts.go), not only its cwd: what the cleanup holds keep.
func checkoutThreads(snap *thread.Snapshot, checkouts func(thread.Thread) []thread.Checkout) []holder {
	out := worktreeThreads(snap)
	if snap == nil {
		return out
	}
	for _, s := range snap.Threads {
		if !s.ArchivedAt.IsZero() {
			continue
		}
		for _, co := range checkouts(s) {
			if !co.Primary && co.Path != "" {
				out = append(out, holder{ID: s.ID, Name: s.Name, Cwd: co.Path})
			}
		}
	}
	return out
}
