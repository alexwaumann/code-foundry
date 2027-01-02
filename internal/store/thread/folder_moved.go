package thread

import (
	"context"
	"maps"
	"slices"

	"github.com/alexwaumann/code-foundry/internal/store/project"
)

// A project's folder moved (project.Registry.Locate): every thread that ran in it, had a checkout
// in it or added a folder of it, archived ones too, takes the same place under the new folder.
//
// Claude finds a conversation by its id wherever its transcript is (checked against Claude Code
// 2.1.352: --resume in another folder reads and appends to the file under the old folder's
// slug), so nothing moves the transcript. A thread without a process takes the new folder at
// its next start. A running one has its cwd in the moved folder by inode but its paths in the old
// one, so it restarts in the new folder, resuming, once it is quiet at its prompt (the
// project-set restart, runner.dirsStale), which Claude needs trusted as a spawn would.

// FolderMoved points the threads at from (or inside it) at the same place under to, says so in
// each one's timeline, and returns the ids of those it changed.
func (m *Manager) FolderMoved(ctx context.Context, from, to string) []string {
	var changed, dirs []string
	m.mu.Lock()
	for id, rec := range m.recs {
		next, ok := movedThread(rec.s, from, to)
		if !ok {
			continue
		}
		rec.s = next
		m.commitLocked(rec, true)
		if rec.run != nil {
			rec.run.folderMoved.Store(&folderMove{from: from, to: to})
			rec.run.dirsStale.Store(true) // its next quiet moment restarts it in the new folder (maybeRestart)
			dirs = append(dirs, next.WorktreePath)
			for _, p := range next.CheckoutPaths {
				dirs = append(dirs, p)
			}
		}
		changed = append(changed, id)
	}
	m.mu.Unlock()
	if len(dirs) > 0 && !m.opts.DisablePreTrust {
		slices.Sort(dirs)
		if _, err := trustWorktrees(m.opts.Paths.Config, slices.Compact(dirs)...); err != nil {
			m.log.Warn("pre-trust a moved folder", "to", to, "err", err)
		}
	}
	slices.Sort(changed)
	if len(changed) > 0 {
		m.log.Info("threads follow a moved folder", "from", from, "to", to, "threads", changed)
	}
	for _, id := range changed {
		// The note also wakes a running Claude's runner, whose next quiet moment restarts it.
		// Not "moved to": a locate that corrects a wrong pick did not move that folder.
		m.noteMembers(ctx, id, "The project's folder is now "+to+" (it was "+from+"): this thread works there now.", liveMovedNote)
	}
	return changed
}

// liveMovedNote ends a moved folder's note while Claude runs.
const liveMovedNote = " Claude restarts there once it is idle."

// folderMove is a folder that moved, from where to where (runner.folderMoved).
type folderMove struct{ from, to string }

// takeFolderMove moves what the runner holds of a moved folder to its new place, before respawn
// starts the next process: its cwd, where the tailer looks first, and a queued move into it. The
// tailer keeps the file it has open: Claude goes on writing the transcript it resumed.
// It returns the folder the thread's own moved to, "" when none did. The run goroutine's.
func (r *runner) takeFolderMove() string {
	fm := r.folderMoved.Swap(nil)
	if fm == nil {
		return ""
	}
	cwd := r.cwd
	r.cwd = project.MovedPath(r.cwd, fm.from, fm.to)
	r.tail.cwd = project.MovedPath(r.tail.cwd, fm.from, fm.to)
	if r.pendingCd != nil {
		r.pendingCd.path = project.MovedPath(r.pendingCd.path, fm.from, fm.to)
	}
	if r.cwd == cwd {
		return ""
	}
	return r.cwd
}

// FolderRestartNote begins the timeline's line once Claude restarted in the folder its own
// moved to; the folder follows.
const FolderRestartNote = "Restarted Claude in "

// movedThread is s with every path at from, or inside it, under to instead, and whether one
// changed. Pure.
func movedThread(s Thread, from, to string) (Thread, bool) {
	changed := false
	move := func(p string) string {
		q := project.MovedPath(p, from, to)
		if q != p {
			changed = true
		}
		return q
	}
	s.WorktreePath = move(s.WorktreePath)
	s.PendingWorktreePath = move(s.PendingWorktreePath)
	if s.PendingMove != nil {
		pm := *s.PendingMove
		pm.Path = move(pm.Path)
		s.PendingMove = &pm
	}
	if len(s.CheckoutPaths) > 0 {
		paths := maps.Clone(s.CheckoutPaths)
		for k, p := range paths {
			paths[k] = move(p)
		}
		s.CheckoutPaths = paths
	}
	if len(s.SpawnAddDirs) > 0 {
		dirs := slices.Clone(s.SpawnAddDirs)
		for i, p := range dirs {
			dirs[i] = move(p)
		}
		s.SpawnAddDirs = dirs
	}
	return s, changed
}
