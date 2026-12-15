package thread

import "time"

// batchClock is the wake batch window's clock (subscriptions_batch.go): when a wake was
// queued, and a timer to the end of its window. It is the monotonic clock, not
// Options.Now (the wall clock). Tests swap in a manual one (Options.batchClock), so a
// window ends when the test moves the clock, not when a busy machine gets round to it.
type batchClock interface {
	Now() time.Time
	// At returns a channel that receives once the clock has reached t, and a stop for it.
	// A time, not a wait from now: the clock can move between reading it and this call.
	At(t time.Time) (<-chan time.Time, func())
}

// realClock is the monotonic clock.
type realClock struct{}

func (realClock) Now() time.Time { return time.Now() }

func (realClock) At(t time.Time) (<-chan time.Time, func()) {
	timer := time.NewTimer(time.Until(t))
	return timer.C, func() { timer.Stop() }
}
