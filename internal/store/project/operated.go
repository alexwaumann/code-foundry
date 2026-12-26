package project

import (
	"context"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
)

// What follows a git operation that the app ran itself (a push, a pull, a fetch, a branch
// deleted). The file watcher would find out too, some time later or, where it cannot
// listen, at the next poll; until then the app would say that the operation is done beside
// counts from before it. So whoever ran it has the store read what it changed, and waits.
//
// What it changed, not everything: a project may have dozens of worktrees, and a status of
// each takes longer than a push. None of the jobs waited for here takes a turn in the
// repository (repolock), so an operation may wait for them in its own.

// Operated is a git operation that ran in a checkout, for AfterOperation.
type Operated struct {
	ProjectID string
	// Worktree is the path of the checkout, as Snapshot has it.
	Worktree string
	// Nested: the operation ran in a repository of its own inside Worktree. This store
	// knows nothing of that one, except what the files in it are to Worktree.
	Nested bool
	// RemoteRefs: it may have moved any ref of a remote (a fetch, a pull), so the default
	// branch may be another one too. Otherwise it moved the checkout's own branch, and
	// where that is on its remote.
	RemoteRefs bool
}

// AfterOperation reads again what o changed and returns once the snapshot, the uncommitted
// files and the refs have it and the changes are published. An error says it did not get
// that far; a status that git refused is not one, and is in the snapshot (Status.Error).
func (g *Git) AfterOperation(ctx context.Context, o Operated) error {
	own := jobKey{kind: jobStatus, projectID: o.ProjectID, path: o.Worktree}
	g.madeChange(own)   // it may have written the checkout's files, which the watcher tells of later
	g.touch.cancel(own) // this covers a pending debounced one
	if o.Nested {
		return g.sched.wait(ctx, own)
	}
	defer bus.Begin(g.bus, isOf(o.ProjectID))()
	g.refsMoved(o.ProjectID)
	if o.RemoteRefs {
		if err := g.sched.wait(ctx, jobKey{kind: jobReconcile, projectID: o.ProjectID}); err != nil {
			return err
		}
	}
	// The base first: a status compares with it.
	if err := g.sched.wait(ctx, jobKey{kind: jobBase, projectID: o.ProjectID}); err != nil {
		return err
	}
	if err := g.sched.wait(ctx, own); err != nil {
		return err
	}
	if err := g.settleCheckouts(ctx, o.ProjectID); err != nil {
		return err
	}
	if o.RemoteRefs {
		g.republishMainFreshness(o.ProjectID)
	}
	return nil
}

// settleTimeout is how long something this store did to a project's refs waits for the
// checkouts to show it, as gitops.SettleTimeout is for an operation.
const settleTimeout = 5 * time.Second

// settleRefs is AfterOperation for what moved refs and ran in no checkout. It waits for at
// most settleTimeout and while ctx lasts; then the rest comes by itself.
func (g *Git) settleRefs(ctx context.Context, projectID string) {
	defer bus.Begin(g.bus, isOf(projectID))()
	g.refsMoved(projectID)
	wait, cancel := context.WithTimeout(ctx, settleTimeout)
	defer cancel()
	err := g.sched.wait(wait, jobKey{kind: jobBase, projectID: projectID})
	if err == nil {
		err = g.settleCheckouts(wait, projectID)
	}
	if err != nil {
		g.sched.request(jobKey{kind: jobUpstreams, projectID: projectID})
	}
}

// isOf reports that an event is about the project. The refs that an operation moved are told of
// before the counts that follow from them have been read, and are one change with them for who
// shows both.
func isOf(projectID string) func(event any) bool {
	return func(event any) bool {
		switch e := event.(type) {
		case CheckoutChanged:
			return e.ProjectID == projectID
		case GitStatusChanged:
			return e.ProjectID == projectID
		}
		return false
	}
}

// settleCheckouts refreshes every checkout of the project whose counts are not those of the
// refs as they are, and returns once they are. Call it once jobBase has run for them.
func (g *Git) settleCheckouts(ctx context.Context, projectID string) error {
	// Where only the base moved, this counts anew without a status.
	if err := g.sched.wait(ctx, jobKey{kind: jobBaseCounts, projectID: projectID}); err != nil {
		return err
	}
	return g.sched.wait(ctx, g.staleStatuses(ctx, projectID)...)
}

// refsMoved drops what was read of the project's refs, and tells who watches them to look
// again. Call it once they have moved.
func (g *Git) refsMoved(projectID string) {
	g.refsCache.invalidate(projectID)
	bus.Publish(g.bus, CheckoutChanged{ProjectID: projectID})
}

// staleStatuses is the status job of every checkout of the project that does not show the
// refs as they are: its branch, its upstream or the base is somewhere else by now. Unlike
// jobUpstreams it does not wait for a status that is running, which may have read the refs
// before they moved: that one is run again. A checkout that has no status yet gets one
// anyway, and one whose last status failed has nothing to compare; neither is listed.
func (g *Git) staleStatuses(ctx context.Context, projectID string) []jobKey {
	st := g.project(projectID)
	if st == nil || !st.meta.Load().Git {
		return nil
	}
	slots := map[string]*wtSlot{}
	var names []string
	g.mu.RLock()
	for p, slot := range st.wts {
		w := slot.cur.Load()
		if w.Status.RefreshedAt.IsZero() || w.Status.Error != "" || w.Head == "" {
			continue
		}
		slots[p] = slot
		if !w.Detached && w.Branch != "" {
			names = append(names, "refs/heads/"+w.Branch)
		}
	}
	g.mu.RUnlock()
	var refs map[string]upstreamInfo
	if len(names) > 0 {
		var err error
		if refs, err = g.readUpstreams(ctx, st.meta.Load().Path, names); err != nil {
			// Which ones moved cannot be told: every one on a branch is listed.
			g.log.Debug("reading upstreams failed", "project", projectID, "err", err)
		}
	}
	base := projectBase{}
	if b := st.base.Load(); b != nil {
		base = *b
	}
	var stale []jobKey
	for p, slot := range slots {
		if slot.mu.TryLock() {
			w := slot.cur.Load()
			current := comparedWith(w, slot.base.Load(), base) &&
				(w.Detached || w.Branch == "" || upstreamMatches(w, refs["refs/heads/"+w.Branch], base.ref))
			slot.mu.Unlock()
			if current {
				continue
			}
		}
		stale = append(stale, jobKey{kind: jobStatus, projectID: projectID, path: p})
	}
	return stale
}

// comparedWith reports whether w's base counts, last made as m, are those with base.
func comparedWith(w *Worktree, m *baseCount, base projectBase) bool {
	if base.sha == "" {
		return w.Status.BaseRef == ""
	}
	return m != nil && m.head == w.Head && m.ref == base.ref && m.sha == base.sha
}
