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
	// MaxReadBytes is the most a read may answer with, as JSON.
	MaxReadBytes = 2 << 20
	// maxWatches is how many watches one page may have at a time.
	maxWatches = 16
	// watchRetry is when a watch that is unavailable tries again without a change.
	watchRetry = time.Minute
)

// ResourceSnapshot holds one complete value or an error, never a delta.
type ResourceSnapshot struct {
	Data json.RawMessage
	Err  error
}

// same: a page that has the one learns nothing from the other.
func (s ResourceSnapshot) same(as ResourceSnapshot) bool {
	if s.Err != nil && as.Err != nil {
		return s.Err.Error() == as.Err.Error() && ReadErrorCode(s.Err) == ReadErrorCode(as.Err)
	}
	return s.Err == nil && as.Err == nil && bytes.Equal(s.Data, as.Data)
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
	if len(data) > MaxReadBytes {
		return ResourceSnapshot{Err: fmt.Errorf("%w: %w", ErrFailedPrecondition, pageapi.Errorf(pageapi.TooLarge, "resource exceeds 2 MiB"))}
	}
	return ResourceSnapshot{Data: data}
}

// An installation page or an artifact edition owns a subscription budget.
type resourceOwner struct {
	page             *FrontendPage
	artifactDocument string
}

// Each read that is watched has one producer and a latest-value mailbox per subscriber.
// Slow documents skip superseded revisions. Dropping the final subscription
// cancels any outstanding request and drops the snapshot immediately.
type resourcePool struct {
	mu     sync.Mutex
	active map[readKey]*resourceFeed
	counts map[resourceOwner]int
	kept   []*prefetched // oldest first
}
type resourceFeed struct {
	revision  uint64
	cancel    context.CancelFunc
	latest    ResourceSnapshot
	listeners map[chan ResourceSnapshot]struct{}
	// reading: a read is under way. outdated: something changed since the last one started.
	reading, outdated bool
}

// WatchFrontendResource validates each new consumer, including cache hits.
func (m *Manager) WatchFrontendResource(ctx context.Context, req FrontendCall) (<-chan ResourceSnapshot, error) {
	g, err := m.authorizePage(req)
	if err != nil {
		return nil, err
	}
	p, ok := m.providers[req.Command]
	if !ok || !g.op.Watch {
		return nil, fmt.Errorf("%w: %q is not a readable resource", ErrFailedPrecondition, req.Command)
	}
	r, err := m.open(p, g.call(req))
	if err != nil {
		return nil, err
	}
	return m.resources.watch(ctx, r, resourceOwner{page: g.page}, g.page.done, g.page.owner.stop)
}

// watch joins the producer of r, or starts it. The caller has just authorized this one
// consumer; the value may be there already from another. done and stop also end the watch,
// and a consumer whose page is already over gets nothing.
func (p *resourcePool) watch(ctx context.Context, r pageRead, owner resourceOwner, done, stop <-chan struct{}) (<-chan ResourceSnapshot, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	select {
	case <-ctx.Done():
		return nil, ctx.Err()
	case <-done:
		return nil, staleVersionError{}
	case <-stop:
		return nil, staleVersionError{}
	default:
	}
	if p.counts[owner] >= maxWatches {
		return nil, fmt.Errorf("%w: too many subscriptions for this page", ErrFailedPrecondition)
	}
	if p.counts == nil {
		p.counts = make(map[resourceOwner]int)
	}
	p.counts[owner]++
	f, ch := p.join(r)
	if k := p.prefetched(r.key); k != nil {
		p.drop(k)
	}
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
		p.leave(r.key, f, ch)
	}()
	return ch, nil
}

// join is another listener of r's producer, which it starts if there is none. What is there
// already is in the channel. Caller holds the pool lock.
func (p *resourcePool) join(r pageRead) (*resourceFeed, chan ResourceSnapshot) {
	f := p.active[r.key]
	if f == nil {
		shared, cancel := context.WithCancel(context.Background())
		f = &resourceFeed{cancel: cancel, listeners: make(map[chan ResourceSnapshot]struct{})}
		if p.active == nil {
			p.active = make(map[readKey]*resourceFeed)
		}
		p.active[r.key] = f
		go p.produce(shared, r, f)
	}
	ch := make(chan ResourceSnapshot, 1)
	f.listeners[ch] = struct{}{}
	if f.latest.Data != nil || f.latest.Err != nil {
		ch <- f.latest
	}
	return f, ch
}

// leave closes a listener's channel, with nothing left in it, and ends the producer that has
// no other. Caller holds the pool lock.
func (p *resourcePool) leave(key readKey, f *resourceFeed, ch chan ResourceSnapshot) {
	delete(f.listeners, ch)
	if len(f.listeners) == 0 {
		delete(p.active, key)
		f.cancel()
	}
	select {
	case <-ch:
	default:
	}
	close(ch)
}

// Caller holds the pool lock. A completed refresh supersedes a read
// that started with an older cached value.
func (f *resourceFeed) publish(next ResourceSnapshot) {
	f.revision++
	if next.same(f.latest) {
		return
	}
	f.latest = next
	for ch := range f.listeners {
		select {
		case <-ch:
		default:
		}
		ch <- next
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
		next := r.run(ctx)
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
