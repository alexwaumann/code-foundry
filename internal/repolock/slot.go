package repolock

import "context"

// Slot is a place in a pool of workers: a buffered channel that holds a value per busy
// worker. It belongs to one goroutine.
type Slot struct {
	pool chan struct{}
	held bool
}

// TakeSlot waits for a place in pool. Release it when the work is done.
func TakeSlot(ctx context.Context, pool chan struct{}) (*Slot, error) {
	s := &Slot{pool: pool}
	return s, s.take(ctx)
}

// Release gives the place back, if it is held: a Do whose wait ended early left it given
// back.
func (s *Slot) Release() {
	if s != nil && s.held {
		<-s.pool
		s.held = false
	}
}

func (s *Slot) try() bool {
	if s == nil || s.held {
		return true
	}
	select {
	case s.pool <- struct{}{}:
		s.held = true
	default:
	}
	return s.held
}

func (s *Slot) take(ctx context.Context) error {
	select {
	case s.pool <- struct{}{}:
		s.held = true
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

type slotKey struct{}

// WithSlot tells Do that the job ctx is for holds s.
func WithSlot(ctx context.Context, s *Slot) context.Context {
	return context.WithValue(ctx, slotKey{}, s)
}

func slotOf(ctx context.Context) *Slot {
	s, _ := ctx.Value(slotKey{}).(*Slot)
	return s
}
