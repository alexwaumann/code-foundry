package pageop

import (
	"context"
	"errors"
	"sync"

	"github.com/alexwaumann/code-foundry/internal/store/plugin"
)

// flight shares one running computation between everybody who asks for the same one. The
// plugin store shares a watched read but not a one-shot one, and some are slow. It keeps no
// value: who asks after the end starts another. The zero flight is ready.
type flight[T any] struct {
	mu      sync.Mutex
	running map[string]*flown[T]
}

type flown[T any] struct {
	waiting int // under flight.mu
	cancel  context.CancelFunc
	done    chan struct{}
	v       T // with err, set before done is closed
	err     error
}

// do is compute's result, from the run in progress under key if there is one. Everybody
// waits until their own ctx ends, and compute's ends when nobody waits any more.
func (f *flight[T]) do(ctx context.Context, key string, compute func(context.Context) (T, error)) (T, error) {
	f.mu.Lock()
	r := f.running[key]
	if r == nil {
		run, cancel := context.WithCancel(context.WithoutCancel(ctx))
		r = &flown[T]{cancel: cancel, done: make(chan struct{}), err: errors.New("the computation panicked")}
		if f.running == nil {
			f.running = map[string]*flown[T]{}
		}
		f.running[key] = r
		go func() {
			plugin.Guard(run, func() { r.v, r.err = compute(run) })
			f.mu.Lock()
			f.drop(key, r)
			f.mu.Unlock()
			cancel()
			close(r.done)
		}()
	}
	r.waiting++
	f.mu.Unlock()

	select {
	case <-r.done:
		return r.v, r.err
	case <-ctx.Done():
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	if r.waiting--; r.waiting == 0 {
		f.drop(key, r) // so that nobody joins a run that is being cancelled
		r.cancel()
	}
	var none T
	return none, ctx.Err()
}

// drop needs f.mu.
func (f *flight[T]) drop(key string, r *flown[T]) {
	if f.running[key] == r {
		delete(f.running, key)
	}
}
