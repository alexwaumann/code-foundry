package plugin

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"sync"
	"time"

	"github.com/alexwaumann/code-foundry/internal/slowread"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

const (
	// maxReadTime is how long a read may take, without the time that it waits for its turn at
	// GitHub (slowread.InLine). A page may well ask for more at once than that line takes in 15 s.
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
	return resourceResult(r.produce(ctx))
}

// produce is the read's value, of any length.
func (r pageRead) produce(ctx context.Context) (data json.RawMessage, err error) {
	ctx, cancel := slowread.WithLimit(ctx, maxReadTime)
	defer cancel()
	err = guard(r.log, func() (err error) {
		data, err = r.read(ctx)
		return err
	})
	return data, err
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

// resourceOwner has a budget of watches: a plugin's page, or one who has no page, a plugin's
// backend or a caller at the command line (data.go).
type resourceOwner struct {
	page    *openPage
	backend *backendData
	caller  string
}

// ends are closed when the owner is over, and with it all that it watches. The watch of anyone
// but a plugin's page ends with the context of its call.
func (o resourceOwner) ends() (done, stop <-chan struct{}) {
	if o.page == nil {
		return nil, nil
	}
	return o.page.done, o.page.stop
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

// resourcePool is everything that is watched. Each read has one feed, whoever watches it and
// whatever they select, and each subscriber a mailbox with the latest value. The end of the
// last subscription cancels a read that is under way and drops the value at once.
type resourcePool struct {
	ear ear

	mu     sync.Mutex
	active map[readKey]*resourceFeed
	counts map[resourceOwner]int
	pages  map[string]*PageWatches
	kept   []*prefetched // oldest first
	// changes counts all that the pool has heard of. A number of it stands for all until then.
	changes uint64
	recent  []*heard // oldest first
	// epoch is where the paces of all feeds start (Paced).
	epoch time.Time
}

// resourceFeed is a read that is run again when something changed. The pool's lock guards what
// it has, but for what says otherwise.
type resourceFeed struct {
	pool   *resourcePool
	read   pageRead
	ctx    context.Context // until nobody watches
	cancel context.CancelFunc
	// latest is the whole value with how the last read ended. Every view is made from it, so that
	// one that joins while nothing can be read has what the others have.
	latest ResourceSnapshot
	views  map[string]*resourceView
	pages  map[*PageWatches]*pageFeed

	// changed is the number of the last change that concerns the value (resourcePool.changes),
	// asked that of the last one before the latest read began, and has the same of the read
	// that latest is from. A value has every change up to has, and may have later ones.
	// changedAt is when the pool heard of the change numbered changed.
	changed, asked, has uint64
	changedAt           time.Time
	// reading: a read is under way, which waits for the network if it said so. It, or the last
	// one, began at began. paced is when the last one began that was not the first, which is no
	// reason for the next to wait (Paced). answered: one has ended.
	reading, waits, answered bool
	began, paced             time.Time
	// due is when the next read is to begin, unless one is under way then, if any is. must:
	// it is for a change that needs no look (Looked). retry is when it is read again without a
	// change, if it is unavailable.
	due, retry time.Time
	timer      *time.Timer
	must       bool
	// reads counts those begun: the one under way is the last, which stop ends. One that was
	// overtaken leaves what it read unsaid.
	reads uint64
	stop  context.CancelFunc
	// ended closes when the read under way ends, for whom waits for it (take). since is the
	// pool's count of changes when it began: it has each of them.
	ended chan struct{}
	since uint64

	// Only the read under way uses these.
	listens bool
	looks   []*look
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
	if page, ok := openPageOf(ctx); ok {
		call.page = page
	}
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
		return pageRead{}, fmt.Errorf("%w: %q is not a readable resource%s", ErrFailedPrecondition, op, NowCalled(op))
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
		return pageRead{}, fmt.Errorf("%w: %s is unavailable%s", ErrFailedPrecondition, op, NowCalled(op))
	}
	if p.guard != nil && !call.pageless {
		// A page's or a plugin's own read: the command line's went through checkCaller.
		return pageRead{}, keptFromPages(op)
	}
	return m.open(p, call)
}

// watch joins the feed of r, or starts it. The caller has just authorized this one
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
	l := p.subscribe(r, ch)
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
		p.leave(l)
	}()
	return ch, nil
}

// subscribe is join for a page, which gets what was prefetched of r. Caller holds the pool lock.
func (p *resourcePool) subscribe(r pageRead, box mailbox) listener {
	l := p.feed(r).join(r.selection, box)
	if k := p.prefetched(r.key); k != nil {
		p.drop(k)
	}
	return l
}

// feed is the one of r, which starts to read if it is new. Caller holds the pool lock, and
// joins it.
func (p *resourcePool) feed(r pageRead) *resourceFeed {
	f := p.active[r.key]
	if f != nil {
		return f
	}
	f = &resourceFeed{pool: p, read: r, views: make(map[string]*resourceView), pages: make(map[*PageWatches]*pageFeed)}
	f.ctx, f.cancel = context.WithCancel(context.WithValue(context.Background(), logKey{}, r.log))
	if p.active == nil {
		p.active, p.epoch = make(map[readKey]*resourceFeed), time.Now()
	}
	p.active[r.key] = f
	f.begin()
	return f
}

// join is another listener of f's values. What is there already of the selection is in the box.
// Caller holds the pool lock.
func (f *resourceFeed) join(s selection, box mailbox) listener {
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

// leave ends a listener's box, and the view and then the feed that has no other. Caller holds
// the pool lock.
func (p *resourcePool) leave(l listener) {
	f := l.feed
	delete(l.view.listeners, l.box)
	if len(l.view.listeners) == 0 {
		delete(f.views, l.view.selection.key)
	}
	if len(f.views) == 0 {
		delete(p.active, f.read.key)
		f.cancel()
		if f.timer != nil {
			f.timer.Stop()
		}
	}
	l.box.end()
}

// publish takes what a read ended with. Caller holds the pool lock.
func (f *resourceFeed) publish(read ResourceSnapshot) {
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

// changed is a change that only l's feed knows of.
func (p *resourcePool) changed(l listening) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if l.ctx.Err() == nil {
		p.changes++
		l.feed.outdate(l, time.Now())
	}
}

// outdate is for the change that the pool has just counted: it concerns f, which is read again
// now, or when its pace allows. Caller holds the pool lock.
func (f *resourceFeed) outdate(l listening, now time.Time) {
	f.changed, f.changedAt = f.pool.changes, now
	f.must = f.must || l.look == nil
	at := now
	if l.pace > 0 {
		// Every feed counts from the pool's epoch, so those that change together are read
		// together.
		turn := now.Add(-(now.Sub(f.pool.epoch) % l.pace))
		if !f.paced.Before(turn) {
			at = turn.Add(l.pace)
		}
	}
	f.want(at)
}

// want has f read at that time or before. Caller holds the pool lock.
func (f *resourceFeed) want(at time.Time) {
	if f.due.IsZero() || at.Before(f.due) {
		f.due = at
		f.plan()
	}
}

// plan begins the next read when it is due. One that is under way plans it at its end. Caller
// holds the pool lock.
func (f *resourceFeed) plan() {
	if f.reading || f.due.IsZero() || f.ctx.Err() != nil {
		return
	}
	switch in := time.Until(f.due); {
	case in <= 0:
		f.begin()
	case f.timer == nil:
		f.timer = time.AfterFunc(in, func() {
			f.pool.mu.Lock()
			defer f.pool.mu.Unlock()
			f.plan()
		})
	default:
		f.timer.Reset(in)
	}
}

func (f *resourceFeed) begin() {
	f.end() // an overtaken read ends here
	f.ended, f.since = make(chan struct{}), f.pool.changes
	f.reads++
	f.reading, f.waits, f.began = true, false, time.Now()
	if f.answered {
		f.paced = f.began
	}
	ctx, stop := context.WithCancel(f.ctx)
	f.stop = stop
	go f.run(ctx, f.reads, stop)
}

// overtake ends the read under way, which waits for the network and began before a change that
// a page waits for, and begins the next one now: that one can have the change, and if the store
// has it, without the network. What the first one reads would come later and say less, so
// nobody hears it. The next one reads whatever it looks at, since the looks of the first one
// were before. Caller holds the pool lock.
func (f *resourceFeed) overtake() {
	if f.ctx.Err() != nil {
		return
	}
	f.stop()
	f.must = true
	f.begin()
}

// end tells who waits for the read under way that it is over. Caller holds the pool lock.
func (f *resourceFeed) end() {
	if f.ended != nil {
		close(f.ended)
		f.ended = nil
	}
}

// outdated: something changed since the last read began. Caller holds the pool lock.
func (f *resourceFeed) outdated() bool { return f.changed > f.asked }

// run is one read. It listens for changes before the first one, so a change that races a slow
// read is a reason for the next. While the value is unavailable, or the changes cannot be
// listened to, f also tries again by itself.
func (f *resourceFeed) run(ctx context.Context, n uint64, stop context.CancelFunc) {
	defer stop()
	p := f.pool
	unheard := f.listen()
	p.hear()
	p.mu.Lock()
	// The read that starts now makes up for every change until here.
	f.asked, f.due = p.changes, time.Time{}
	must := f.must || !f.answered
	f.must = false
	p.mu.Unlock()
	next, read := ResourceSnapshot{Err: unheard}, true
	if unheard == nil {
		if read = f.looked() || must; read {
			next = f.read.run(slowread.Tell(context.WithValue(ctx, followedKey{}, true), func() { f.waiting(n) }))
		}
		// What next shows may have been published since.
		p.hear()
	}

	p.mu.Lock()
	defer p.mu.Unlock()
	if n != f.reads {
		return // overtaken by the read under way, which is for everything that this one was
	}
	f.reading, f.answered = false, true
	f.end() // who waits has the pool's lock only after what follows
	if f.ctx.Err() != nil {
		return
	}
	f.has = f.asked
	if read {
		f.publish(next)
		f.retry = time.Time{}
		if unheard != nil || next.Err != nil && ReadErrorCode(next.Err).Retried() {
			f.retry = time.Now().Add(watchRetry)
		}
	}
	if !f.retry.IsZero() {
		f.must = true
		f.want(f.retry)
	}
	f.settle()
	f.plan()
}

// settle is for the pages that show f, and what waits for it there: its value is newer, or
// nobody is to wait for it. Caller holds the pool lock.
func (f *resourceFeed) settle() {
	for _, shown := range f.pages {
		if shown.group != nil {
			shown.group.check()
		} else {
			shown.given = f.has
		}
		shown.page.settled()
	}
}

// waiting is said by read n when it waits for the network now.
func (f *resourceFeed) waiting(n uint64) {
	f.pool.mu.Lock()
	defer f.pool.mu.Unlock()
	if n == f.reads && f.reading && !f.waits {
		f.waits = true
		f.settle()
	}
}

// listen starts everything that may change the value if it has not yet, or nothing and says
// why.
func (f *resourceFeed) listen() (err error) {
	if f.listens {
		return nil
	}
	// Of no further use once f has ended, and before that only if it cannot listen.
	ctx, stop := context.WithCancel(f.ctx)
	defer func() {
		if f.listens = err == nil; !f.listens {
			stop()
		}
	}()
	var followers []*follower
	f.looks = nil
	return guard(f.read.log, func() error {
		err := listening{ctx: ctx, feed: f, followers: &followers}.all(f.read.changes())
		if err == nil {
			err = f.pool.follow(ctx, f, followers)
		}
		if err != nil {
			return fmt.Errorf("%w: %w", ErrFailedPrecondition, pageapi.Errorf(pageapi.Unavailable, "%w", err))
		}
		return nil
	})
}

// looked reports whether one of f's looks finds something else on the disk than before the last
// read. Each looks before every read, so that the next time is about what has changed since.
func (f *resourceFeed) looked() (differs bool) {
	for _, k := range f.looks {
		found := true
		Guard(f.ctx, func() { found = k.differs() })
		differs = differs || found
	}
	return differs
}
