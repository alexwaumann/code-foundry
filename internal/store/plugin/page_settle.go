package plugin

import (
	"context"
	"fmt"
	"slices"
	"time"

	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// settleWait is the longest that a page waits for the result of its action because of what it
// watches. It is more than pageWait, since a reply that comes too early is what the page cannot
// make up for: its code goes on with what it was shown before. It is no longer than people take
// an action for one that is still under way. Reads of the disk and of the daemon's own stores
// take a few milliseconds, and git in a very large repository some hundred.
const settleWait = time.Second

// settling waits until a page shows what had changed by some moment. The pool's lock guards it.
type settling struct {
	// need is the change that each feed still has to show. One that is read ever again is done
	// with the first read that has this change, so a stream does not hold it up.
	need map[*pageFeed]uint64
	done chan struct{} // closed when need is empty, which is so once the page has ended
}

// SettlePageWatches returns when the open page called session was told everything that changed
// from began until the call, as far as it watches it: every watch that the action may have
// changed is read again, and its group has let it go. The window calls it when an action of the
// page has succeeded, and hands the page the result after the message of the returned number
// (Taken), so that the page's code goes on with watches that show what the action did.
//
// action is the page's action or navigation that succeeded. Only its watches of the reads that
// the operation declares it changes (pageapi.Operation.Changes) are waited for: what else
// changed meanwhile, such as a file that another program writes, is none of its doing and does
// not hold up its result. One that changes no read is not waited for at all. Without an action
// that is declared, as for a request to a plugin's backend, every watch may be the action's.
//
// A watch whose last change came before began is none of the action's either: a slow read of
// it, under way since before, does not hold up the result. A zero began is the start of time.
//
// What a store does because another one changed, as the layout closes the tabs of a snoozed thread,
// is the action's too, though it may come after the reply: it is waited for first
// (Options.CaughtUp).
//
// Nobody waits for a read that waits for the network, nor for longer than settleWait, and what
// changes during the wait does not prolong it. A read that waits for the network but began before
// the change cannot show it, and does not excuse its feed: the next read begins at once in its
// place (resourceFeed.overtake), and is waited for unless it waits for the network too.
func (m *Manager) SettlePageWatches(ctx context.Context, session string, began time.Time, action string) (number uint64, err error) {
	p := &m.resources
	of := m.changedBy(action)
	ctx, cancel := context.WithTimeout(ctx, settleWait)
	defer cancel()
	if m.opts.CaughtUp != nil && (of == nil || len(of) > 0) {
		m.opts.CaughtUp(ctx)
	}
	p.hear()
	p.mu.Lock()
	w := p.open(session)
	if w == nil {
		p.mu.Unlock()
		return 0, fmt.Errorf("%w: the page's watches are over", ErrNotFound)
	}
	s := w.settle(time.Now(), began, of)
	p.mu.Unlock()
	if s != nil {
		select {
		case <-s.done:
		case <-ctx.Done():
		}
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	delete(w.settling, s)
	if len(w.told) > 0 {
		w.owed = true
		return w.taken + 1, nil
	}
	return w.taken, nil
}

// changedBy are the reads that the action can change, or nil if any may be its: it is none that
// a page can ask for.
func (m *Manager) changedBy(action string) []string {
	op, ok := m.operations[action]
	if !ok || op.Kind != pageapi.Action && op.Kind != pageapi.Navigation {
		return nil
	}
	return append([]string{}, op.Changes()...)
}

// settle begins to wait for the feeds that the page shows as they were before the last change,
// if that came after began, nil if there is none. Of reads it waits only for those named in of,
// unless that is nil. They are read now, whatever their pace. Caller holds the pool lock.
func (w *PageWatches) settle(now, began time.Time, of []string) *settling {
	s := &settling{need: make(map[*pageFeed]uint64), done: make(chan struct{})}
	for _, watch := range w.watches {
		f := watch.of
		if f.feed.changedAt.Before(began) || of != nil && !slices.Contains(of, f.feed.read.key.op) {
			continue
		}
		// One that shows nothing yet is as good as read again if its first read began later.
		if n := f.feed.changed; f.given < n && (f.shown || f.feed.outdated()) {
			s.need[f] = n
		}
	}
	if len(s.need) == 0 {
		return nil
	}
	if w.settling == nil {
		w.settling = make(map[*settling]struct{})
	}
	w.settling[s] = struct{}{}
	for f := range s.need {
		if f.feed.outdated() {
			f.feed.want(now)
		}
	}
	w.settled()
	return s
}

// settled ends the waits for which nothing is left. It is called when that may have come true.
// Caller holds the pool lock.
func (w *PageWatches) settled() {
	for s := range w.settling {
		for f, n := range s.need {
			switch {
			case f.given >= n || f.watches == 0:
				delete(s.need, f)
			case f.feed.reading && f.feed.waits && f.feed.asked >= n:
				delete(s.need, f) // nobody waits for the network
			case f.feed.reading && f.feed.waits:
				f.feed.overtake()
			}
		}
		if len(s.need) == 0 {
			close(s.done)
			delete(w.settling, s)
		}
	}
}
