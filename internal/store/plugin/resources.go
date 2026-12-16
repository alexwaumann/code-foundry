package plugin

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"sync"
	"time"

	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

const (
	maxReadTime = 15 * time.Second
	// MaxReadBytes is the most that a page gets of a read, as JSON: the value, or the fields it
	// selected (selection.of).
	MaxReadBytes = 2 << 20
	// maxHeldBytes is the most that a whole value may have, from which pages select. The host
	// holds it for as long as one of them watches.
	maxHeldBytes = 16 << 20
	// maxWatches is how many watches one page may have at a time: a list may have each row watch
	// its own, and a page that starts them and never ends them is told so. The page and its window
	// have the same limit (pageClient.js, bridge.js, pageWatches.ts). Each costs a producer here
	// when nobody else has the resource. A thousand of file.stat, which asks every second, were
	// measured at 50 MB and a twentieth of a core.
	maxWatches = 1000
	// watchRetry is when a watch that is unavailable tries again without a change.
	watchRetry = time.Minute
)

// ResourceSnapshot is all that there is to know of a resource now, never a delta: its value and
// how it is. The value is all that its listener asked for: the declared result, or the fields it
// selected.
type ResourceSnapshot struct {
	// Data is the value. Beside an Err it is the last one that was read, which a watch has if the
	// failure says nothing against it (pageapi.ErrorCode.KeepsValue). A single read never has both.
	Data json.RawMessage
	// Err is why the value could not be read now, nil if it was.
	Err error
	// Cleared, beside an Err, is that there was an answer since the last value, and it was that
	// there is none to have. Without it and without Data, nothing was ever read here, and who
	// still has a value from before, as from the daemon that ran until now, may keep that one.
	// Err alone does not tell the two apart: a slow listener misses the not-found before an
	// unavailable.
	Cleared bool
}

// there: something was read, or failed to be.
func (s ResourceSnapshot) there() bool { return s.Data != nil || s.Err != nil }

// same: a page that has the one learns nothing from the other.
func (s ResourceSnapshot) same(as ResourceSnapshot) bool {
	if (s.Err == nil) != (as.Err == nil) || s.Cleared != as.Cleared {
		return false
	}
	if s.Err != nil && (s.Err.Error() != as.Err.Error() || ReadErrorCode(s.Err) != ReadErrorCode(as.Err)) {
		return false
	}
	return bytes.Equal(s.Data, as.Data)
}

// after is what a watch that had last shows once a read has ended with s.
func (s ResourceSnapshot) after(last ResourceSnapshot) ResourceSnapshot {
	switch {
	case s.Err == nil:
		return s
	case !ReadErrorCode(s.Err).KeepsValue():
		return ResourceSnapshot{Err: s.Err, Cleared: true}
	}
	return ResourceSnapshot{Data: last.Data, Err: s.Err, Cleared: last.Cleared}
}

func (r pageRead) run(ctx context.Context) ResourceSnapshot {
	ctx, cancel := context.WithTimeout(ctx, maxReadTime)
	defer cancel()
	var data json.RawMessage
	err := guard(r.log, func() (err error) {
		data, err = r.read(ctx)
		return err
	})
	return resourceResult(data, err)
}

// listen starts everything that may change the value, or nothing and says why.
func (r pageRead) listen(ctx context.Context, changed func()) (err error) {
	ctx, stop := context.WithCancel(context.WithValue(ctx, logKey{}, r.log))
	defer func() {
		if err != nil {
			stop()
		}
	}()
	return guard(r.log, func() error {
		for _, start := range r.changes() {
			if err := start(ctx, changed); err != nil {
				return fmt.Errorf("%w: %w", ErrFailedPrecondition, pageapi.Errorf(pageapi.Unavailable, "%w", err))
			}
		}
		return nil
	})
}

func resourceResult(data json.RawMessage, err error) ResourceSnapshot {
	if err != nil {
		return ResourceSnapshot{Err: fmt.Errorf("%w: %w", ErrFailedPrecondition, err)}
	}
	if len(data) > maxHeldBytes {
		return ResourceSnapshot{Err: tooLarge(maxHeldBytes)}
	}
	return ResourceSnapshot{Data: data}
}

func tooLarge(limit int) error {
	return fmt.Errorf("%w: %w", ErrFailedPrecondition, pageapi.Errorf(pageapi.TooLarge, "resource exceeds %d MiB", limit>>20))
}

// resourceOwner has a budget of watches: an installation page, or one who has no page, a plugin's
// backend or a caller at the command line (data.go).
type resourceOwner struct {
	page    *FrontendPage
	backend *backendData
	caller  string
}

// ends are closed when the owner is over, and with it all that it watches. The watch of anyone
// but an installation page ends with the context of its call.
func (o resourceOwner) ends() (done, stop <-chan struct{}) {
	if o.page == nil {
		return nil, nil
	}
	return o.page.done, o.page.owner.stop
}

// over is why the owner, or a call of it, cannot watch any more.
func (o resourceOwner) over(ctx context.Context) error {
	done, stop := o.ends()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-done:
		return staleVersionError{}
	case <-stop:
		return staleVersionError{}
	default:
		return nil
	}
}

// Each read that is watched has one producer, whatever its listeners select, and a latest-value
// mailbox per subscriber. Slow documents skip superseded revisions. Dropping the final
// subscription cancels any outstanding request and drops the snapshot immediately.
type resourcePool struct {
	mu     sync.Mutex
	active map[readKey]*resourceFeed
	counts map[resourceOwner]int
	pages  map[string]*PageWatches
	kept   []*prefetched // oldest first
}
type resourceFeed struct {
	revision uint64
	cancel   context.CancelFunc
	// latest is the whole value with how the last read ended. Every view is made from it, so that
	// one that joins while nothing can be read has what the others have.
	latest ResourceSnapshot
	views  map[string]*resourceView
	// reading: a read is under way. outdated: something changed since the last one started.
	reading, outdated bool
}

// resourceView is the part of a feed's value that some of its listeners selected. Those with
// the same selection share it, so that it is made once for each value, and hear only when it
// is another one.
type resourceView struct {
	selection selection
	latest    ResourceSnapshot
	listeners map[mailbox]struct{}
}

// listener is one that gets the values of a view, in its box.
type listener struct {
	feed *resourceFeed
	view *resourceView
	box  mailbox
}

// mailbox is where the latest value waits until its listener takes it. The pool's lock is held
// for both methods, so what one revision puts into several is there for all or for none.
type mailbox interface {
	put(ResourceSnapshot)
	// end throws away what is still in there. Nothing comes after it.
	end()
}

// mail is the mailbox of a listener that has no other.
type mail chan ResourceSnapshot

func (m mail) put(s ResourceSnapshot) {
	m.drain()
	m <- s
}

func (m mail) end() {
	m.drain()
	close(m)
}

func (m mail) drain() {
	select {
	case <-m:
	default:
	}
}

// readResource answers the read op once. It, watchResource and prefetchResource are the one way
// to a page operation's data, for a caller that has checked who asks and that they may: the
// call has the arguments, whose they are and which fields are wanted.
func (m *Manager) readResource(ctx context.Context, op string, call pageCall) ResourceSnapshot {
	r, err := m.resource(op, call)
	if err != nil {
		return ResourceSnapshot{Err: err}
	}
	return m.resources.read(ctx, r)
}

// watchResource gives the value of the read op, and each later one in which something that the
// call selects is different, until ctx ends or the owner does. The channel then closes.
func (m *Manager) watchResource(ctx context.Context, op string, call pageCall, owner resourceOwner) (<-chan ResourceSnapshot, error) {
	r, err := m.watchable(op, call)
	if err != nil {
		return nil, err
	}
	return m.resources.watch(ctx, r, owner)
}

func (m *Manager) watchable(op string, call pageCall) (pageRead, error) {
	if !m.operations[op].Watch {
		return pageRead{}, fmt.Errorf("%w: %q is not a readable resource", ErrFailedPrecondition, op)
	}
	return m.resource(op, call)
}

// prefetchResource reads the value of op for a later read or watch of the same arguments, and
// keeps all of it, since what those will select is not known.
func (m *Manager) prefetchResource(ctx context.Context, op string, call pageCall) error {
	if !m.operations[op].Prefetch() {
		return notPrefetched(op)
	}
	r, err := m.resource(op, call)
	if err != nil {
		return err
	}
	return m.resources.prefetch(ctx, r)
}

func (m *Manager) resource(op string, call pageCall) (pageRead, error) {
	p, ok := m.providers[op]
	if !ok || p.op.Kind != pageapi.Read {
		return pageRead{}, fmt.Errorf("%w: %s is unavailable", ErrFailedPrecondition, op)
	}
	return m.open(p, call)
}

// watch joins the producer of r, or starts it. The caller has just authorized this one
// consumer; the value may be there already from another. The end of its owner also ends the
// watch, and a consumer whose page is already over gets nothing.
func (p *resourcePool) watch(ctx context.Context, r pageRead, owner resourceOwner) (<-chan ResourceSnapshot, error) {
	done, stop := owner.ends()
	p.mu.Lock()
	defer p.mu.Unlock()
	if err := owner.over(ctx); err != nil {
		return nil, err
	}
	if p.counts[owner] >= owner.limit() {
		return nil, owner.full()
	}
	if p.counts == nil {
		p.counts = make(map[resourceOwner]int)
	}
	p.counts[owner]++
	ch := make(mail, 1)
	l := p.follow(r, ch)
	go func() {
		select {
		case <-ctx.Done():
		case <-done:
		case <-stop:
		}
		p.mu.Lock()
		defer p.mu.Unlock()
		p.counts[owner]--
		if p.counts[owner] == 0 {
			delete(p.counts, owner)
		}
		p.leave(r.key, l)
	}()
	return ch, nil
}

// follow is join for a page, which gets what was prefetched of r. Caller holds the pool lock.
func (p *resourcePool) follow(r pageRead, box mailbox) listener {
	l := p.join(r, r.selection, box)
	if k := p.prefetched(r.key); k != nil {
		p.drop(k)
	}
	return l
}

// join is another listener of r's producer, which it starts if there is none. What is there
// already of the selection is in the box. Caller holds the pool lock.
func (p *resourcePool) join(r pageRead, s selection, box mailbox) listener {
	f := p.active[r.key]
	if f == nil {
		shared, cancel := context.WithCancel(context.Background())
		f = &resourceFeed{cancel: cancel, views: make(map[string]*resourceView)}
		if p.active == nil {
			p.active = make(map[readKey]*resourceFeed)
		}
		p.active[r.key] = f
		go p.produce(shared, r, f)
	}
	v := f.views[s.key]
	if v == nil {
		v = &resourceView{selection: s, listeners: make(map[mailbox]struct{})}
		f.views[s.key] = v
		if f.latest.there() {
			v.latest = s.of(f.latest)
		}
	}
	v.listeners[box] = struct{}{}
	if v.latest.there() {
		box.put(v.latest)
	}
	return listener{feed: f, view: v, box: box}
}

// leave ends a listener's box, and the view and then the producer that has no other. Caller
// holds the pool lock.
func (p *resourcePool) leave(key readKey, l listener) {
	delete(l.view.listeners, l.box)
	if len(l.view.listeners) == 0 {
		delete(l.feed.views, l.view.selection.key)
	}
	if len(l.feed.views) == 0 {
		delete(p.active, key)
		l.feed.cancel()
	}
	l.box.end()
}

// publish takes what a read ended with. Caller holds the pool lock. A completed refresh
// supersedes a read that started with an older cached value.
func (f *resourceFeed) publish(read ResourceSnapshot) {
	f.revision++
	next := read.after(f.latest)
	if next.same(f.latest) {
		return
	}
	f.latest = next
	for _, v := range f.views {
		v.publish(v.selection.of(next))
	}
}

func (v *resourceView) publish(next ResourceSnapshot) {
	if next.same(v.latest) {
		return
	}
	v.latest = next
	for box := range v.listeners {
		box.put(next)
	}
}

// produce reads r, and again after each change, until ctx ends. It listens for changes
// before the first read, so one that races a slow read is a reason for the next. While the
// value is unavailable, or the changes cannot be listened to, it also tries again by itself.
func (p *resourcePool) produce(ctx context.Context, r pageRead, f *resourceFeed) {
	stale := make(chan struct{}, 1)
	changed := func() {
		p.mu.Lock()
		f.outdated = true
		p.mu.Unlock()
		select {
		case stale <- struct{}{}:
		default:
		}
	}
	listening := false
	for ctx.Err() == nil {
		if !listening {
			if err := r.listen(ctx, changed); err != nil {
				p.mu.Lock()
				f.publish(ResourceSnapshot{Err: err})
				p.mu.Unlock()
				wait(ctx, nil, time.After(watchRetry))
				continue
			}
			listening = true
		}
		// The read that starts now makes up for every change until here.
		select {
		case <-stale:
		default:
		}
		p.mu.Lock()
		revision := f.revision
		f.reading, f.outdated = true, false
		p.mu.Unlock()
		next := r.run(context.WithValue(ctx, followedKey{}, true))
		p.mu.Lock()
		f.reading = false
		superseded := revision != f.revision
		if !superseded {
			f.publish(next)
		}
		p.mu.Unlock()
		if superseded {
			// Which of the two is newer is not known, so ask again.
			continue
		}
		var retry <-chan time.Time
		if next.Err != nil && ReadErrorCode(next.Err) == pageapi.Unavailable {
			retry = time.After(watchRetry)
		}
		wait(ctx, stale, retry)
	}
}

func wait(ctx context.Context, stale <-chan struct{}, retry <-chan time.Time) {
	select {
	case <-ctx.Done():
	case <-stale:
	case <-retry:
	}
}
