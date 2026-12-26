package plugin

import (
	"cmp"
	"context"
	"fmt"
	"maps"
	"slices"

	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// PageWatches is everything that one open page watches, as its window hears of it: on one
// stream, however many there are. A stream for each would be a WebSocket for each, and WebKit
// refuses the whole window another one after about two hundred.
//
// What one change is to the page comes out of one Take: the new value of every resource that it
// concerns (pageGroup), whichever fields their watches select. One that starts later begins
// where the others are.
type PageWatches struct {
	pool *resourcePool
	// open is a watch with its arguments checked, if the page may have it.
	open    func(PageWatch) (pageRead, error)
	changed chan struct{}
	over    <-chan struct{}

	// The pool's lock guards the rest. taken counts the messages that Take made, and owed is
	// that there is to be another one, though nothing may be left to tell (SettlePageWatches).
	watches map[uint64]pageWatch
	told    map[uint64]PageWatchValue
	// later are watches whose value for a change that the next message brings part of is still
	// to come (pageFeed.later).
	later    map[uint64]struct{}
	taken    uint64
	owed     bool
	settling map[*settling]struct{}
}

// PageWatch is a watch that a page starts. ID is the window's number for it, another one for
// each that it ever starts.
type PageWatch struct {
	ID                 uint64
	Resource, ArgsJSON string
	// Select is as FrontendCall.Select.
	Select []string
}

// PageWatchValue is the latest value of a watch.
type PageWatchValue struct {
	ID uint64
	ResourceSnapshot
	// Refused: the watch did not start, and this is all that there is of it.
	Refused bool
}

type pageWatch struct {
	listener
	of *pageFeed
}

var errTooManyWatches = fmt.Errorf("%w: %w", ErrFailedPrecondition,
	pageapi.Errorf(pageapi.TooMany, "this page already has %d watches, the most it may have; end some, or watch only what is in view", maxWatches))

// WatchFrontendResources is the watches of the mounted page that req names, none to begin with,
// until ctx ends or the page does. ChangePageWatches calls them session.
func (m *Manager) WatchFrontendResources(ctx context.Context, req FrontendCall, session string) (*PageWatches, error) {
	g, err := m.callingPage(req)
	if err != nil {
		return nil, err
	}
	if err := m.countPageCall(g); err != nil {
		return nil, err
	}
	if req.Window {
		g.grant = m.fileGrant(req.Tab, g.in, g.uctx.Path)
	}
	return m.resources.page(ctx, session, resourceOwner{page: g.page}, func(w PageWatch) (pageRead, error) {
		if _, err := m.pageOperation(g, w.Resource, true); err != nil {
			return pageRead{}, err
		}
		return m.watchable(w.Resource, g.call(FrontendCall{Command: w.Resource, ArgsJSON: w.ArgsJSON, Select: w.Select}))
	})
}

// WatchArtifactResources is WatchFrontendResources for one view of a trusted HTML page. The
// caller owns the revocable context, which says who owns the page (WithPageOwners).
func (m *Manager) WatchArtifactResources(ctx context.Context, session string) (*PageWatches, error) {
	owners := pageOwners(ctx)
	return m.resources.page(ctx, session, resourceOwner{}, func(w PageWatch) (pageRead, error) {
		if !artifactRead(m.operations[w.Resource], true) {
			return pageRead{}, noArtifactResource(w.Resource)
		}
		return m.watchable(w.Resource, pageCall{args: w.ArgsJSON, fields: w.Select, readers: owners})
	})
}

// ChangePageWatches ends watches of the open page called session, and then starts others. One
// that cannot start says so with its first value, and the rest go on.
func (m *Manager) ChangePageWatches(session string, start []PageWatch, end []uint64) error {
	p := &m.resources
	p.mu.Lock()
	w := p.open(session)
	if w == nil {
		p.mu.Unlock()
		return fmt.Errorf("%w: the page's watches are over", ErrNotFound)
	}
	for _, id := range end {
		w.end(id)
	}
	p.mu.Unlock()
	w.Start(start)
	return nil
}

// Start starts watches of the page, as ChangePageWatches does: one that cannot start says so with
// its first value, and the rest go on.
func (w *PageWatches) Start(start []PageWatch) {
	p := w.pool
	for _, watch := range start {
		// A provider's Normalize may read the disk.
		r, err := w.open(watch)
		p.mu.Lock()
		w.start(watch.ID, r, err)
		p.mu.Unlock()
	}
}

// open is the open page called session, or nil. One that is over is not, though the pool may still
// have to let go of it. Caller holds the pool lock.
func (p *resourcePool) open(session string) *PageWatches {
	if w := p.pages[session]; w != nil && !w.isOver() {
		return w
	}
	return nil
}

func (p *resourcePool) page(ctx context.Context, session string, owner resourceOwner, open func(PageWatch) (pageRead, error)) (*PageWatches, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if err := owner.over(ctx); err != nil {
		return nil, err
	}
	if session == "" || p.pages[session] != nil {
		return nil, fmt.Errorf("%w: a page's watches need a name of their own", ErrInvalidArgument)
	}
	ctx, cancel := context.WithCancel(ctx)
	w := &PageWatches{pool: p, open: open, changed: make(chan struct{}, 1), over: ctx.Done(),
		watches: make(map[uint64]pageWatch), told: make(map[uint64]PageWatchValue), later: make(map[uint64]struct{})}
	if p.pages == nil {
		p.pages = make(map[string]*PageWatches)
	}
	p.pages[session] = w
	done, stop := owner.ends()
	go func() {
		defer cancel()
		select {
		case <-ctx.Done():
		case <-done:
		case <-stop:
		}
		p.mu.Lock()
		defer p.mu.Unlock()
		delete(p.pages, session)
		for id := range w.watches {
			w.end(id)
		}
	}()
	return w, nil
}

// start follows r as id, or gives id the reason why not. Caller holds the pool lock.
func (w *PageWatches) start(id uint64, r pageRead, err error) {
	if _, there := w.watches[id]; there || w.isOver() {
		return
	}
	if err == nil && len(w.watches) >= maxWatches {
		err = errTooManyWatches
	}
	if err != nil {
		w.tell(PageWatchValue{ID: id, ResourceSnapshot: ResourceSnapshot{Err: err}, Refused: true})
		return
	}
	f := w.pool.feed(r)
	of := f.pages[w]
	if of == nil {
		of = &pageFeed{page: w, feed: f}
		f.pages[w] = of
		of.joinRecent()
	}
	of.watches++
	w.watches[id] = pageWatch{listener: w.pool.subscribe(r, pageMail{of, id}), of: of}
	if of.group != nil {
		of.group.check() // its first value may be one that nobody waits for
	} else {
		of.given = f.has
	}
}

// end ends id, if there is one. Caller holds the pool lock.
func (w *PageWatches) end(id uint64) {
	if watch, ok := w.watches[id]; ok {
		delete(w.watches, id)
		w.pool.leave(watch.listener)
		if watch.of.watches--; watch.of.watches == 0 {
			delete(watch.of.feed.pages, w)
			if g := watch.of.group; g != nil {
				watch.of.leave()
				g.check()
			}
			w.settled()
		}
	}
	delete(w.told, id) // of one that was refused
	delete(w.later, id)
}

func (w *PageWatches) isOver() bool {
	select {
	case <-w.over:
		return true
	default:
		return false
	}
}

func (w *PageWatches) tell(v PageWatchValue) {
	w.told[v.ID] = v
	delete(w.later, v.ID)
	w.wake()
}

func (w *PageWatches) wake() {
	select {
	case w.changed <- struct{}{}:
	default:
	}
}

// pageMail is the mailbox of one of a page's watches. All of them are emptied together.
type pageMail struct {
	of *pageFeed
	id uint64
}

func (m pageMail) put(s ResourceSnapshot) {
	m.of.put(PageWatchValue{ID: m.id, ResourceSnapshot: s})
}

func (m pageMail) end() {
	delete(m.of.held, m.id)
	delete(m.of.page.told, m.id)
	delete(m.of.page.later, m.id)
}

// Changed is sent to when there may be something to Take.
func (w *PageWatches) Changed() <-chan struct{} { return w.changed }

// Over is closed when the page has ended, and everything that it watches.
func (w *PageWatches) Over() <-chan struct{} { return w.over }

// Take is the latest value of each watch that has another one than when it was last taken, the
// oldest watch first, and the watches whose value for a change of which these are a part is still
// to come (pageFeed.later), in one message.
func (w *PageWatches) Take() (values []PageWatchValue, later []uint64) {
	w.pool.mu.Lock()
	defer w.pool.mu.Unlock()
	values = slices.SortedFunc(maps.Values(w.told), func(a, b PageWatchValue) int { return cmp.Compare(a.ID, b.ID) })
	later = slices.Sorted(maps.Keys(w.later))
	clear(w.told)
	clear(w.later)
	if len(values) > 0 || len(later) > 0 || w.owed {
		w.taken++
		w.owed = false
	}
	return values, later
}

// Taken is the number of the last message that the page gets, the first being 1. After a Take
// of nothing it may still be a new one, which somebody waits for.
func (w *PageWatches) Taken() uint64 {
	w.pool.mu.Lock()
	defer w.pool.mu.Unlock()
	return w.taken
}
