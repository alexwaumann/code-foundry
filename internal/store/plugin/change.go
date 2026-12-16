package plugin

import (
	"context"
	"log/slog"
	"reflect"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
)

// Change is a reason to read a watched value again: On an event, or whatever else a provider
// hears of (From).
//
// One event often concerns several values that a page shows, and the page gets the new ones
// together (pageGroup). That takes knowing all of them to be outdated before the first is read
// again, so a Change does not listen to the bus itself: the pool hears each event once and asks
// the Changes whom it concerns (ear).
//
// If one cannot start, as when the folder to follow is not there yet, pages hear that the watch
// is unavailable, with the error's text and without a value that would go stale. Every other
// Change of the watch ends, and all start again after watchRetry.
type Change struct{ start func(listening) error }

// listening is the feed that a Change is for, and how it is to take the change.
type listening struct {
	ctx  context.Context // until the feed has ended, or another Change could not start
	feed *resourceFeed
	// followers are those who ask for events. They hear nothing before all have started.
	followers *[]*follower
	tracked   *tracked
	pace      time.Duration
	look      *look
}

// follower is one that hears the events of a type on behalf of a feed.
type follower struct {
	listening
	bus      *bus.Bus
	event    reflect.Type
	concerns func(event any) bool // nil for every one
}

// On is a change at every event of type T that concerns the arguments, or at every one of
// them if concerns is nil. No two events are asked about at a time, so concerns may remember
// something (Tracked). It holds up every other watch and must not read the disk, or wait.
func On[T any](b *bus.Bus, concerns func(T) bool) Change {
	return Change{func(l listening) error {
		f := &follower{listening: l, bus: b, event: reflect.TypeFor[T]()}
		if concerns != nil {
			f.concerns = func(e any) bool { return concerns(e.(T)) }
		}
		*l.followers = append(*l.followers, f)
		return nil
	}}
}

// Tracked is changes that tell whom an event concerns by something they remember, such as the
// threads that are in a list. look finds it out. It is called before the first event, and
// instead of asking about the events when some were missed. It never runs beside a concerns.
func Tracked(look func(), changes ...Change) Change {
	return Change{func(l listening) error {
		l.tracked = &tracked{look}
		return l.all(changes)
	}}
}

type tracked struct{ look func() }

// From is the changes of something that does not publish them on the bus, such as a clock or a
// file that others write. start calls changed whenever the value may have changed, until ctx
// ends. It must be listening when it returns, since the first read follows, and must not
// block. changed returns at once and may be called at any time; calls during a read make one
// more read. What start does in a goroutine goes through Guard.
//
// A source with events belongs in On: what start hears of them by a subscription of its own
// comes to each watch at another time, and a page shows one before the other.
func From(start func(ctx context.Context, changed func()) error) Change {
	return Change{func(l listening) error { return start(l.ctx, func() { l.feed.pool.changed(l) }) }}
}

// Every is a change each d, for a source that stops following what nobody reads for a while.
func Every(d time.Duration) Change {
	return From(func(ctx context.Context, changed func()) error {
		tick := time.NewTicker(d)
		go func() {
			defer tick.Stop()
			for {
				select {
				case <-ctx.Done():
					return
				case <-tick.C:
					changed()
				}
			}
		}()
		return nil
	})
}

// Paced is changes that lead to at most one read in each d, for a source that can change more
// often than is of use to anybody, such as a log or a text that is being written. The first
// one is read at once, what changes after it together, and the last one always. All that have
// the same d read at the same times, so that values which change together come together and
// none waits for the pace of another.
func Paced(d time.Duration, changes ...Change) Change {
	return Change{func(l listening) error {
		l.pace = d
		return l.all(changes)
	}}
}

// Looked is changes that may be about something else, which only a look at the disk can tell.
// look says what is there now, in any words, and the value is read again only when they are
// other ones than before the last read. It runs where the read would.
func Looked(now func() string, changes ...Change) Change {
	return Change{func(l listening) error {
		l.look = &look{now: now}
		l.feed.looks = append(l.feed.looks, l.look)
		return l.all(changes)
	}}
}

type look struct {
	now  func() string
	last string
}

// differs looks, and reports whether there is something else than the last time.
func (k *look) differs() bool {
	now := k.now()
	was := k.last
	k.last = now
	return now != was
}

func (l listening) all(changes []Change) error {
	for _, c := range changes {
		if err := c.start(l); err != nil {
			return err
		}
	}
	return nil
}

// logKey is where the context of From has the operation's logger.
type logKey struct{}

// Guard runs f, part of the work of From in a goroutine of its own, where a panic would stop
// the daemon. It logs the panic instead.
func Guard(ctx context.Context, f func()) {
	log, ok := ctx.Value(logKey{}).(*slog.Logger)
	if !ok {
		log = slog.Default()
	}
	_ = guard(log, func() error { f(); return nil })
}
