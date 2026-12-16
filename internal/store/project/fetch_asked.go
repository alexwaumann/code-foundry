package project

import (
	"context"
	"errors"
	"sync"
	"time"

	"github.com/alexwaumann/code-foundry/internal/repolock"
)

// Fetches that something asks for because it knows that a remote has new commits: a pull
// request was merged there. The fetch loop does them as it does its own, so such a fetch is
// the scheduled one, sooner. It takes its turn in the repository and gives way there like
// that one, pulls what that one would have pulled (afterFetch), and puts the next one off by
// an interval. With fetching turned off there is no loop, and so there is none of these.
//
// One that fails is not tried again before the next interval: without a network every try
// would.

// askAgain is how long after one that gave way to somebody in the repository a fetch that was
// asked for is tried again.
const askAgain = time.Minute

// askedFetches are the projects whose next fetch is wanted sooner than their interval says.
// The zero value is ready to use.
type askedFetches struct {
	mu sync.Mutex
	// gap is how long after the last fetch began the next one is wanted.
	gap map[string]time.Duration
	// after are those asked for while a fetch ran, which may not have seen what they are for.
	// They wait for its end.
	after map[string]time.Duration
}

// FetchSoon fetches project id once as soon as its last fetch is gap ago, instead of at the
// end of its interval. Several calls before that come to one fetch. It returns at once, and
// does nothing for a project that is not registered or while fetching is turned off.
func (g *Git) FetchSoon(id string, gap time.Duration) {
	if !g.fetchLoop || g.project(id) == nil {
		return
	}
	g.askFetch(id, gap)
}

func (g *Git) askFetch(id string, gap time.Duration) {
	g.asked.mu.Lock()
	g.asked.gap = sooner(g.asked.gap, id, gap)
	g.asked.mu.Unlock()
	select {
	case g.fetchNudge <- struct{}{}:
	default:
	}
}

// sooner is m with gap for id, unless it has a shorter one.
func sooner(m map[string]time.Duration, id string, gap time.Duration) map[string]time.Duration {
	if m == nil {
		m = map[string]time.Duration{}
	}
	if was, ok := m[id]; !ok || gap < was {
		m[id] = gap
	}
	return m
}

// pace is every, with what was asked for.
func (a *askedFetches) pace(every func(string) time.Duration) func(string) time.Duration {
	return func(id string) time.Duration {
		d := every(id)
		a.mu.Lock()
		defer a.mu.Unlock()
		if gap, ok := a.gap[id]; ok {
			d = min(d, gap)
		}
		return d
	}
}

// take removes id's, which is fetched now.
func (a *askedFetches) take(id string) (was bool) {
	a.mu.Lock()
	defer a.mu.Unlock()
	_, was = a.gap[id]
	delete(a.gap, id)
	return was
}

// wait has id's wait for the fetch that is running.
func (a *askedFetches) wait(id string) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if gap, ok := a.gap[id]; ok {
		a.after = sooner(a.after, id, gap)
		delete(a.gap, id)
	}
}

// ended returns what was asked for while id's fetch ran.
func (a *askedFetches) ended(id string) (gap time.Duration, ok bool) {
	a.mu.Lock()
	defer a.mu.Unlock()
	gap, ok = a.after[id]
	delete(a.after, id)
	return gap, ok
}

// forget drops an unregistered project's.
func (a *askedFetches) forget(id string) {
	a.mu.Lock()
	defer a.mu.Unlock()
	delete(a.gap, id)
	delete(a.after, id)
}

// askedMeanwhile asks for what was asked for while id's fetch ran, now that it ended.
func (g *Git) askedMeanwhile(id string) {
	if gap, ok := g.asked.ended(id); ok {
		g.askFetch(id, gap)
	}
}

// fetchAsked is fetch, with asked saying that somebody waits for what it brings.
func (g *Git) fetchAsked(ctx context.Context, id string, asked bool) {
	if err := g.fetch(ctx, id); asked && errors.Is(err, repolock.ErrGaveWay) && ctx.Err() == nil {
		g.askFetch(id, askAgain)
	}
}
