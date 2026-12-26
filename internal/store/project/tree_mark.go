package project

import "path/filepath"

// Whether anything changed in a checkout's files since a moment, for a reader that keeps an
// answer by CheckoutRevision (CheckoutReader.TreeMark). The revision looks at the files that
// the checkout's last status named, so an edit of another file moves it only once the status
// that the edit leads to has run. The file watcher has heard of the edit before that.

// newSlot is a worktree's slot with a mark of its own: one that a slot made in place of
// another, which the watcher may not have told of yet, does not give the same.
func (g *Git) newSlot() *wtSlot {
	s := &wtSlot{}
	s.heard.Store(g.heard.Add(1))
	return s
}

// heardLocked moves the mark of the worktree whose status k is, for a change in its files or
// one the watcher may have missed. Nothing for the zero key, or one of a worktree the store
// does not have. The caller holds g.mu.
func (g *Git) heardLocked(k jobKey) {
	if k.kind != jobStatus {
		return
	}
	if st := g.projects[k.projectID]; st != nil {
		if slot := st.wts[k.path]; slot != nil {
			slot.heard.Store(g.heard.Add(1))
		}
	}
}

// madeChange is heardLocked for a change that the app made itself.
func (g *Git) madeChange(k jobKey) {
	g.mu.RLock()
	defer g.mu.RUnlock()
	g.heardLocked(k)
}

// TreeMark implements CheckoutReader.
func (g *Git) TreeMark(projectID, path string) (mark uint64, ok bool) {
	path = filepath.Clean(path) // as gitWorktree finds it
	if real, err := filepath.EvalSymlinks(path); err == nil {
		path = real
	}
	g.mu.RLock()
	defer g.mu.RUnlock()
	st := g.projects[projectID]
	if st == nil {
		return 0, false
	}
	slot := st.wts[path]
	// The routes are the worktrees that the watcher is asked to follow, and the stream that
	// runs may not cover one of them yet, or no more: one that could not start keeps the
	// paths it had.
	if t, routed := g.routes[path]; slot == nil || !routed || t.kind != wkRoot || g.fs == nil || !g.fs.covers(path) {
		return 0, false
	}
	return slot.heard.Load(), true
}
