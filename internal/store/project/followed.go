package project

import (
	"sync"
	"time"
)

// A checkout that a page shows is followed as closely as one that the app shows: its edits
// are looked at in the shorter window, and the backstop poll and the fetch of its project
// come at the live interval rather than the idle one. It does not become active
// (worktreeActive): who looks at a checkout must not have it pulled, or have the paths that
// change in it collected for the app's windows.
//
// A page can show a row for each of a thousand checkouts, and nobody fetches for a thousand.
// So the intervals get longer with their number, until they are the idle ones.

const (
	// followedCheckouts and followedProjects are how many are polled and fetched within one
	// live interval because they are followed. If there are more, the interval is longer by
	// as much.
	followedCheckouts = 50
	followedProjects  = 10
)

// followers counts who follows each checkout, by its status job.
type followers struct {
	mu sync.Mutex
	n  map[jobKey]int
}

// FollowCheckout implements CheckoutReader.
func (g *Git) FollowCheckout(projectID, path string) (release func()) {
	k := jobKey{kind: jobStatus, projectID: projectID, path: path}
	f := &g.followed
	f.mu.Lock()
	if f.n == nil {
		f.n = map[jobKey]int{}
	}
	f.n[k]++
	first := f.n[k] == 1
	f.mu.Unlock()
	if first {
		g.nudgeTiers() // what was read of it may be as old as the idle interval
		g.look(k)      // a page opened on it: the user looks at it now (look.go)
	}
	return sync.OnceFunc(func() {
		f.mu.Lock()
		defer f.mu.Unlock()
		if f.n[k]--; f.n[k] == 0 {
			delete(f.n, k)
		}
	})
}

// has reports whether somebody follows the checkout whose status job is k.
func (f *followers) has(k jobKey) bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.n[k] > 0
}

// checkouts is every followed checkout's status job.
func (f *followers) checkouts() map[jobKey]bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	out := make(map[jobKey]bool, len(f.n))
	for k := range f.n {
		out[k] = true
	}
	return out
}

// projects is the id of every project with a followed checkout.
func (f *followers) projects() map[string]bool {
	out := map[string]bool{}
	for k := range f.checkouts() {
		out[k.projectID] = true
	}
	return out
}

// pace is a tier's interval for something live, followed or neither, when n of its kind are
// followed and limit of them fit into one live interval.
func (t tier) pace(live, followed bool, n, limit int) time.Duration {
	if live || !followed {
		return t.every(live)
	}
	return min(t.idle, t.live*time.Duration(max(n, limit))/time.Duration(limit))
}

// projectPace is the interval of every project's periodic job, at now.
func (g *Git) projectPace(t tier, now time.Time) func(id string) time.Duration {
	followed := g.followed.projects()
	return func(id string) time.Duration {
		return t.pace(g.projectLive(id, now), followed[id], len(followed), followedProjects)
	}
}
