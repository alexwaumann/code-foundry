package plugin

import (
	"context"
	"errors"
	"reflect"
	"slices"
	"sync"
	"sync/atomic"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
)

// ear is how the pool learns of changes: each once, in the order in which they were published,
// and to its end before anything is done with it. When it has heard of a change (hear), all
// that the change concerns is known to be outdated, also what will not be read for a while.
//
// A read hears before it starts and, what matters more, before what it found is published. A
// store whose state was there to be read has published why (bus.Commit), so a value never
// leaves with a change that the pool does not know of.
//
// Its lock is taken before that of a store, which a concerns may read, and before the pool's.
// So it is never waited for with one of them held.
type ear struct {
	mu        sync.Mutex
	bus       *bus.Bus
	queue     *bus.Queue
	followers map[reflect.Type]map[*follower]struct{}
	actions   map[*bus.Action]map[*PageWatches]*pageGroup
	// woken: somebody is about to hear, so no other is needed for what is published until then.
	woken atomic.Bool
}

// heard is a change of the last moments, for who joins a page while others still show the
// state before it.
type heard struct {
	number uint64
	at     time.Time
	change bus.Change
	feeds  map[*resourceFeed]struct{} // whom it concerns
}

// hear takes in every change that was published until now.
func (p *resourcePool) hear() {
	p.ear.mu.Lock()
	defer p.ear.mu.Unlock()
	p.hearLocked()
}

// wake has somebody hear soon. One waits at a time: reads hear too, and empty the queue, so
// under a flood of events there would be one more for each read, and the next read behind all
// of them.
func (p *resourcePool) wake() {
	if !p.ear.woken.CompareAndSwap(false, true) {
		return
	}
	go func() {
		p.ear.mu.Lock()
		defer p.ear.mu.Unlock()
		p.ear.woken.Store(false) // what comes from here on may be too late for this one
		p.hearLocked()
	}()
}

func (p *resourcePool) hearLocked() {
	if p.ear.queue == nil {
		return
	}
	// Whom they concern is asked without the pool's lock, and then they take it once, however
	// many there are.
	var marks []func()
	for _, c := range p.ear.queue.Take() {
		switch {
		case c.Began != nil:
			p.ear.actions[c.Began] = make(map[*PageWatches]*pageGroup)
		case c.Ended != nil:
			groups := p.ear.actions[c.Ended]
			delete(p.ear.actions, c.Ended)
			marks = append(marks, func() { p.actionEnded(groups) })
		default:
			if of := p.ear.concerned(c); len(of) > 0 {
				actions := p.ear.actionsOf(c)
				marks = append(marks, func() { p.outdate(c, of, actions) })
			}
		}
	}
	if len(marks) == 0 {
		return
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	for _, mark := range marks {
		mark()
	}
}

// concerned are the followers whom c concerns.
func (e *ear) concerned(c bus.Change) (out []*follower) {
	for _, ev := range c.Events {
		for f := range e.followers[ev.Type] {
			if f.concernedBy(ev.Value) {
				out = append(out, f)
			}
		}
	}
	// Any of the events that were missed may have been about any of those who follow them.
	looked := make(map[*tracked]bool)
	for t := range c.Missed {
		for f := range e.followers[t] {
			if f.tracked != nil && !looked[f.tracked] {
				looked[f.tracked] = true
				Guard(f.ctx, f.tracked.look)
			}
			out = append(out, f)
		}
	}
	return out
}

// concernedBy also is when there is no telling, since concerns panicked.
func (f *follower) concernedBy(event any) bool {
	ours := true
	if f.concerns != nil {
		Guard(f.ctx, func() { ours = f.concerns(event) })
	}
	return ours
}

// actionsOf are the groups of the actions that c is a part of, by page.
func (e *ear) actionsOf(c bus.Change) (out []map[*PageWatches]*pageGroup) {
	for a, groups := range e.actions {
		for _, ev := range c.Events {
			if a.Has(ev.Value) {
				out = append(out, groups)
				break
			}
		}
	}
	return out
}

// follow has these followers of f hear what is published from now on, until ctx ends.
func (p *resourcePool) follow(ctx context.Context, f *resourceFeed, followers []*follower) error {
	if len(followers) == 0 {
		return nil
	}
	e := &p.ear
	e.mu.Lock()
	defer e.mu.Unlock()
	for _, o := range followers {
		if e.queue == nil {
			e.bus, e.queue = o.bus, bus.NewQueue(o.bus, 0, p.wake)
			e.followers = make(map[reflect.Type]map[*follower]struct{})
			e.actions = make(map[*bus.Action]map[*PageWatches]*pageGroup)
		}
		if o.bus != e.bus {
			return errors.New("the changes of one store's operations come from one bus")
		}
	}
	p.hearLocked() // what is before them is not theirs
	for _, o := range followers {
		if e.followers[o.event] == nil {
			e.followers[o.event] = make(map[*follower]struct{})
			e.queue.Listen(o.event)
		}
		e.followers[o.event][o] = struct{}{}
	}
	looked := make(map[*tracked]bool)
	for _, o := range followers {
		if o.tracked != nil && !looked[o.tracked] {
			looked[o.tracked] = true
			Guard(ctx, o.tracked.look)
		}
	}
	context.AfterFunc(ctx, func() { e.unfollow(followers) })
	p.joinRecent(f, followers)
	return nil
}

func (e *ear) unfollow(followers []*follower) {
	e.mu.Lock()
	defer e.mu.Unlock()
	for _, o := range followers {
		all := e.followers[o.event]
		delete(all, o)
		if len(all) == 0 {
			delete(e.followers, o.event)
			e.queue.Unlisten(o.event)
		}
	}
}

// joinRecent finds the changes of the last moments that f is concerned by as well. Its first
// read finds their state, which others on its page may not show yet. The ear is locked.
func (p *resourcePool) joinRecent(f *resourceFeed, followers []*follower) {
	p.mu.Lock()
	recent := slices.Clone(p.youngest(time.Now()))
	p.mu.Unlock()
	var ours []*heard
	for _, h := range recent {
		for _, o := range followers {
			if h.concerns(o) {
				ours = append(ours, h)
				break
			}
		}
	}
	if len(ours) == 0 {
		return
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	for _, h := range ours {
		h.feeds[f] = struct{}{}
	}
	for _, page := range f.pages {
		page.joinRecent()
	}
}

// concerns reports that the change concerns o, or may: what o remembers is of now, and so says
// nothing of an event from before.
func (h *heard) concerns(o *follower) bool {
	if h.change.Missed[o.event] {
		return true
	}
	for _, ev := range h.change.Events {
		if ev.Type == o.event && (o.tracked != nil || o.concernedBy(ev.Value)) {
			return true
		}
	}
	return false
}

// youngest are the changes that a page may still wait for. Caller holds the pool lock.
func (p *resourcePool) youngest(now time.Time) []*heard {
	i := 0
	for i < len(p.recent) && (now.Sub(p.recent[i].at) > pageWait || len(p.active) == 0) {
		i++
	}
	clear(p.recent[:i])
	p.recent = p.recent[i:]
	return p.recent
}
