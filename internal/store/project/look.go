package project

import (
	"sync"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
)

// A look: the user came back to the app (a window became key) or opened what shows a
// checkout (a thread, its Changes, a diff). An edit made outside the app's threads, in an
// editor or a terminal, reaches the store by an FSEvents event, and a file event service that
// is behind or in a bad state drops some without a flag: the edit then stays unseen until the
// backstop poll, five minutes for a live worktree and fifteen for an idle one. A look
// refreshes the status of what the user looks at, so it is at most LookFresh old then. It is
// no timer: nothing runs while the user stays, and two looks within LookFresh cost one
// refresh.

// LookFresh is how old a status may be and a look not refresh it: a status refresh is some
// 30-40 ms of git, and a window and a thread opening together are one look.
const LookFresh = 5 * time.Second

// Looked is sent when a look refreshes the worktree at Path: the file finder's listing of it
// may be as stale as its status was (internal/daemon fileindex_watch.go). It is published as
// itself, not as an Event, so the GUI's event stream does not carry it.
type Looked struct{ ProjectID, Path string }

// looks is when each worktree was last looked at.
type looks struct {
	mu sync.Mutex
	at map[jobKey]time.Time
}

// Look refreshes the status of the worktree at path now, unless it is fresh: refreshed, or
// looked at, within LookFresh. Unknown paths are ignored.
func (g *Git) Look(path string) {
	if k, ok := g.statusKey(path); ok {
		g.look(k)
	}
}

// LookShown looks at what the app's windows may show besides threads, whose worktrees the
// daemon looks at itself (it knows which threads are open): every checkout a page follows,
// and every worktree whose detail was asked for within DetailWatch.
func (g *Git) LookShown() {
	keys := g.followed.checkouts()
	now := g.now()
	ds := &g.details
	ds.mu.Lock()
	for k, at := range ds.requested {
		if now.Sub(at) <= DetailWatch {
			keys[jobKey{kind: jobStatus, projectID: k.projectID, path: k.path}] = true
		}
	}
	ds.mu.Unlock()
	for k := range keys {
		g.look(k)
	}
}

// look asks for k's status refresh at once unless it is fresh.
func (g *Git) look(k jobKey) {
	now := g.now()
	g.mu.RLock()
	var refreshed time.Time
	known := false
	if st := g.projects[k.projectID]; st != nil && st.meta.Load().Git {
		if slot := st.wts[k.path]; slot != nil {
			refreshed, known = slot.cur.Load().Status.RefreshedAt, true
		}
	}
	g.mu.RUnlock()
	if !known || now.Sub(refreshed) < LookFresh {
		return
	}
	l := &g.looks
	l.mu.Lock()
	if l.at == nil {
		l.at = map[jobKey]time.Time{}
	}
	if at, ok := l.at[k]; ok && now.Sub(at) < LookFresh {
		l.mu.Unlock()
		return
	}
	for old, at := range l.at {
		if now.Sub(at) >= LookFresh {
			delete(l.at, old)
		}
	}
	l.at[k] = now
	l.mu.Unlock()
	// A status under way that has not yet read the checkout joins the look: on a big repository
	// its git status takes seconds, and a second after it would be a look's cost twice. One
	// that has read it cannot show an edit made since, so the look asks for another, which the
	// scheduler runs once that one ends. A queued one takes the look's priority.
	if g.sched.reading(k) {
		g.log.Debug("worktree looked at before its status read it", "project", k.projectID, "path", k.path)
	} else {
		g.log.Debug("worktree looked at", "project", k.projectID, "path", k.path, "status age", now.Sub(refreshed).Round(time.Millisecond))
		g.touch.cancel(k) // this refresh covers a pending debounced one
		g.sched.requestHigh(k)
	}
	bus.Publish(g.bus, Looked{ProjectID: k.projectID, Path: k.path})
}
