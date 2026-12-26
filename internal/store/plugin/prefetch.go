package plugin

import (
	"context"
	"fmt"
	"slices"
	"time"
)

const (
	// prefetchKept is how long a prefetched value waits for the call it is for.
	prefetchKept = 30 * time.Second
	// maxPrefetched is how many wait at a time. One more ends the oldest.
	maxPrefetched = 8
)

func notPrefetched(op string) error {
	return fmt.Errorf("%w: %s cannot be prefetched%s", ErrInvalidArgument, op, NowCalled(op))
}

// prefetched is a listener of a read's feed on behalf of the next page that asks for the
// value. While it is there the feed reads again after each change, as for a watch.
type prefetched struct {
	listener
	key   readKey
	timer *time.Timer
}

// prefetch reads r for whoever asks for it next, with read or watch, and returns once the
// value is there, or with the reason why it is not. A failure is not kept. The end of ctx ends
// only the waiting.
//
// A value that its arguments do not name is read and not kept, since nobody would say that it
// is outdated. That leaves the provider's own source with what the next read needs.
func (p *resourcePool) prefetch(ctx context.Context, r pageRead) error {
	if r.unnamed {
		return r.run(ctx).Err
	}
	p.mu.Lock()
	ch := make(mail, 1)
	k := &prefetched{key: r.key, listener: p.feed(r).join(selection{}, ch)}
	k.timer = time.AfterFunc(maxReadTime+prefetchKept, func() { p.expire(k) })
	if old := p.prefetched(r.key); old != nil {
		p.drop(old)
	} else if len(p.kept) == maxPrefetched {
		p.drop(p.kept[0])
	}
	p.kept = append(p.kept, k)
	p.mu.Unlock()

	done := make(chan error, 1)
	go func() {
		// Closed without a value: a page has asked for it already, or others took its place.
		first, ok := <-ch
		if first.Err != nil {
			p.expire(k)
		} else if ok {
			k.timer.Reset(prefetchKept)
		}
		done <- first.Err
	}()
	select {
	case err := <-done:
		return err
	case <-ctx.Done():
		return ctx.Err()
	}
}

// read answers with what was prefetched of r, also when that is still on its way, and reads
// otherwise. Nothing from before a change is an answer, and no failure of a prefetch is.
func (p *resourcePool) read(ctx context.Context, r pageRead) ResourceSnapshot {
	if s, ok := p.take(ctx, r); ok {
		return s
	}
	return r.selection.of(r.run(ctx))
}

// take is what was prefetched of r. The feed reads again after a change, and a read owes the
// caller what of the value had changed when it asked: the first value of the feed whose read began after
// that is the answer, also one under way, which the caller waits for rather than reading a
// second time. A change that comes while it waits is for the watches, or the next read. So a page
// reads its own write, and is never held up by later ones. If none under way has every change
// the caller's read must have, or the value is a failure, the caller reads itself. The caller's
// end ends only its waiting: the feed reads on for whoever else follows it.
func (p *resourcePool) take(ctx context.Context, r pageRead) (ResourceSnapshot, bool) {
	p.hear()
	p.mu.Lock()
	k := p.prefetched(r.key)
	if k == nil {
		p.mu.Unlock()
		return ResourceSnapshot{}, false
	}
	// The last change that concerns the value. The pool counts every value's, and the count a
	// read began at holds each of them that came before.
	need := k.feed.changed
	l := k.feed.join(r.selection, make(mail, 1))
	p.drop(k)
	p.mu.Unlock()
	defer func() {
		p.mu.Lock()
		defer p.mu.Unlock()
		p.leave(l)
	}()
	for {
		p.mu.Lock()
		f := l.feed
		switch {
		case f.answered && f.has >= need:
			s := l.view.latest
			p.mu.Unlock()
			return s, s.Data != nil && s.Err == nil
		case !f.reading || max(f.asked, f.since) < need:
			p.mu.Unlock()
			return ResourceSnapshot{}, false
		}
		ended := f.ended
		p.mu.Unlock()
		select {
		case <-ended:
		case <-ctx.Done():
			return ResourceSnapshot{}, false
		}
	}
}

// prefetched is what waits for the next call of key, if anything does. Caller holds the pool
// lock, also for drop.
func (p *resourcePool) prefetched(key readKey) *prefetched {
	for _, k := range p.kept {
		if k.key == key {
			return k
		}
	}
	return nil
}

func (p *resourcePool) drop(k *prefetched) {
	k.timer.Stop()
	p.kept = slices.DeleteFunc(p.kept, func(o *prefetched) bool { return o == k })
	p.leave(k.listener)
}

func (p *resourcePool) expire(k *prefetched) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if slices.Contains(p.kept, k) {
		p.drop(k)
	}
}
