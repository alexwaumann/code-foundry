// Package slowread lets a read say that it has to wait for something outside of this computer, or
// for its turn at it. Who asked may then go on with what else there is, instead of finding out by
// waiting too, and does not take the line for a read that hangs.
package slowread

import (
	"context"
	"sync"
	"time"
)

type (
	key      struct{}
	limitKey struct{}
)

// Tell is ctx with f to be called when what runs with it says that it waits. It may be called
// more than once, and from any goroutine.
func Tell(ctx context.Context, f func()) context.Context { return context.WithValue(ctx, key{}, f) }

// OnNetwork says that what runs with ctx waits for the network from now on.
func OnNetwork(ctx context.Context) {
	if f, ok := ctx.Value(key{}).(func()); ok {
		f()
	}
}

// WithLimit is context.WithTimeout, but the time that what runs with the context spends in a line
// of the app's own (InLine) does not count.
func WithLimit(ctx context.Context, d time.Duration) (context.Context, context.CancelFunc) {
	l := &limited{Context: ctx, done: make(chan struct{}), left: d}
	l.mu.Lock()
	l.run()
	l.mu.Unlock()
	stop := context.AfterFunc(ctx, func() { l.finish(ctx.Err()) })
	return l, func() {
		stop()
		l.finish(context.Canceled)
	}
}

// InLine says that what runs with ctx waits for its turn, behind others of this app, until it
// calls the result. Calling that again does nothing.
func InLine(ctx context.Context) (turn func()) {
	l, ok := ctx.Value(limitKey{}).(*limited)
	if !ok {
		return func() {}
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.lines++; l.lines == 1 && l.err == nil {
		l.timer.Stop()
		l.left = time.Until(l.end)
	}
	return sync.OnceFunc(func() {
		l.mu.Lock()
		defer l.mu.Unlock()
		if l.lines--; l.lines == 0 && l.err == nil {
			l.run()
		}
	})
}

// limited is a context whose deadline moves on while its work stands in line.
type limited struct {
	context.Context
	done chan struct{}

	mu  sync.Mutex
	err error
	// lines is in how many lines its work stands. Meanwhile left is what it has left of its time,
	// and otherwise it ends at end, when timer is due.
	lines int
	left  time.Duration
	end   time.Time
	timer *time.Timer
}

// run has the time count from now on. Caller holds the lock.
func (l *limited) run() {
	l.end = time.Now().Add(l.left)
	l.timer = time.AfterFunc(l.left, func() {
		l.mu.Lock()
		// It may have got in line, and even out of it again, just as this was due.
		over := l.lines == 0 && !time.Now().Before(l.end)
		l.mu.Unlock()
		if over {
			l.finish(context.DeadlineExceeded)
		}
	})
}

func (l *limited) finish(err error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.err != nil {
		return
	}
	l.err = err
	l.timer.Stop()
	close(l.done)
}

func (l *limited) Done() <-chan struct{} { return l.done }

func (l *limited) Err() error {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.err
}

// Deadline is the one of now, and that of who asked for l while the work stands in line.
func (l *limited) Deadline() (time.Time, bool) {
	outer, ok := l.Context.Deadline()
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.lines > 0 || ok && outer.Before(l.end) {
		return outer, ok
	}
	return l.end, true
}

func (l *limited) Value(k any) any {
	if k == (limitKey{}) {
		return l
	}
	return l.Context.Value(k)
}
