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
	maxReadTime  = 15 * time.Second
	maxReadBytes = 2 << 20
	// maxWatches is how many watches one page may have at a time.
	maxWatches = 16
)

// ResourceSnapshot holds one complete value or an error, never a delta.
type ResourceSnapshot struct {
	Data json.RawMessage
	Err  error
}

func (r pageRead) run(ctx context.Context) ResourceSnapshot {
	ctx, cancel := context.WithTimeout(ctx, maxReadTime)
	defer cancel()
	return resourceResult(r.read(ctx))
}

func resourceResult(data json.RawMessage, err error) ResourceSnapshot {
	if err != nil {
		return ResourceSnapshot{Err: fmt.Errorf("%w: %w", ErrFailedPrecondition, err)}
	}
	if len(data) > maxReadBytes {
		return ResourceSnapshot{Err: fmt.Errorf("%w: %w", ErrFailedPrecondition, pageapi.Errorf(pageapi.TooLarge, "resource exceeds 2 MiB"))}
	}
	if !json.Valid(data) {
		return ResourceSnapshot{Err: fmt.Errorf("%w: invalid resource response", ErrFailedPrecondition)}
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
}
type resourceFeed struct {
	revision  uint64
	cancel    context.CancelFunc
	latest    ResourceSnapshot
	listeners map[chan ResourceSnapshot]struct{}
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
	r, err := p.open(req.ArgsJSON)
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
	if p.active == nil {
		p.active = make(map[readKey]*resourceFeed)
		p.counts = make(map[resourceOwner]int)
	}
	if p.counts[owner] >= maxWatches {
		return nil, fmt.Errorf("%w: too many subscriptions for this page", ErrFailedPrecondition)
	}
	f := p.active[r.key]
	if f == nil {
		shared, cancel := context.WithCancel(context.Background())
		f = &resourceFeed{cancel: cancel, listeners: make(map[chan ResourceSnapshot]struct{})}
		p.active[r.key] = f
		go p.produce(shared, r, f)
	}
	ch := make(chan ResourceSnapshot, 1)
	f.listeners[ch] = struct{}{}
	p.counts[owner]++
	if f.latest.Data != nil || f.latest.Err != nil {
		ch <- f.latest
	}
	go func() {
		select {
		case <-ctx.Done():
		case <-done:
		case <-stop:
		}
		p.mu.Lock()
		defer p.mu.Unlock()
		delete(f.listeners, ch)
		p.counts[owner]--
		if p.counts[owner] == 0 {
			delete(p.counts, owner)
		}
		if len(f.listeners) == 0 {
			delete(p.active, r.key)
			f.cancel()
		}
		select {
		case <-ch:
		default:
		}
		close(ch)
	}()
	return ch, nil
}

// Caller holds the pool lock. A completed refresh supersedes a read
// that started with an older cached value.
func (f *resourceFeed) publish(next ResourceSnapshot) {
	f.revision++
	if next.Err == nil && f.latest.Err == nil && bytes.Equal(next.Data, f.latest.Data) {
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
// before the first read, so one that races a slow read is a reason for the next.
func (p *resourcePool) produce(ctx context.Context, r pageRead, f *resourceFeed) {
	stale := make(chan struct{}, 1)
	changed := func() {
		select {
		case stale <- struct{}{}:
		default:
		}
	}
	for _, listen := range r.changes() {
		listen(ctx, changed)
	}
	for ctx.Err() == nil {
		p.mu.Lock()
		revision := f.revision
		p.mu.Unlock()
		next := r.run(ctx)
		p.mu.Lock()
		if revision == f.revision {
			f.publish(next)
		}
		p.mu.Unlock()
		select {
		case <-ctx.Done():
		case <-stale:
		}
	}
}
