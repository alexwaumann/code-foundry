// Package bus is a typed, in-process publish/subscribe event bus.
//
// Events are routed by their Go type. Each subscriber has a bounded buffer; Publish
// never blocks. If a subscriber's buffer is full the event is dropped for that
// subscriber only, and the drop is counted on both the subscription and the bus.
//
//	b := bus.New()
//	sub := bus.Subscribe[ThreadChanged](b, 64)
//	defer sub.Close()
//	bus.Publish(b, ThreadChanged{ID: "s1"})
//	ev := <-sub.C()
//
// A change that takes several events is published with Commit, so that nobody hears half of
// it, and one who has to know of every change before it looks at the state has a Queue.
package bus

import (
	"reflect"
	"sync"
	"sync/atomic"
)

// DefaultBuffer is the per-subscriber buffer size used when Subscribe is given n <= 0.
const DefaultBuffer = 64

// Bus routes events to subscribers by type. The zero value is not usable; use New.
type Bus struct {
	mu     sync.RWMutex
	nextID uint64
	topics map[reflect.Type]map[uint64]any // values are *Subscription[T]
	queues []*Queue
	drops  atomic.Uint64
}

// New returns an empty bus.
func New() *Bus {
	return &Bus{topics: make(map[reflect.Type]map[uint64]any)}
}

// Dropped returns the total number of events dropped across all subscribers.
func (b *Bus) Dropped() uint64 { return b.drops.Load() }

// Subscription receives events of type T. Read from C until it is closed.
type Subscription[T any] struct {
	bus   *Bus
	key   reflect.Type
	id    uint64
	ch    chan T
	drops atomic.Uint64
	seen  uint64 // drops Missed has reported; the receiving goroutine's
	once  sync.Once
}

// C returns the receive channel. It is closed by Close.
func (s *Subscription[T]) C() <-chan T { return s.ch }

// Dropped returns how many events found this subscriber's buffer full. Nearly all were
// missed; one that got in on Publish's second try is counted too. A subscriber that checks
// the count on every receive always learns of a drop.
func (s *Subscription[T]) Dropped() uint64 { return s.drops.Load() }

// Missed reports whether events were dropped since it last said so, for a subscriber that
// ignores some of what it receives: call it on every event, before looking at the event,
// since a dropped one may have been the only one that mattered. When it returns true it has
// also discarded the backlog, and the subscriber rebuilds once from current state. That
// covers the dropped and discarded events, as publishers change their state before they
// publish. New arrivals during the drain stay queued for the next receive.
//
// Only the goroutine that receives from C may call it.
func (s *Subscription[T]) Missed() bool {
	dropped := s.Dropped()
	if dropped == s.seen {
		return false
	}
	// Only acknowledge drops observed before draining. A producer can refill the
	// queue and drop a newer update during the drain. In that case the remaining
	// events could roll back the snapshot, so the next receive must resync again.
	s.seen = dropped
	for range len(s.ch) {
		<-s.ch
	}
	return true
}

// Close unsubscribes and closes C. It is safe to call more than once.
func (s *Subscription[T]) Close() {
	s.once.Do(func() {
		s.bus.mu.Lock()
		defer s.bus.mu.Unlock()
		if subs := s.bus.topics[s.key]; subs != nil {
			delete(subs, s.id)
			if len(subs) == 0 {
				delete(s.bus.topics, s.key)
			}
		}
		close(s.ch)
	})
}

// Subscribe registers a subscriber for events of type T with a buffer of n events
// (DefaultBuffer if n <= 0).
func Subscribe[T any](b *Bus, n int) *Subscription[T] {
	if n <= 0 {
		n = DefaultBuffer
	}
	key := reflect.TypeFor[T]()
	b.mu.Lock()
	defer b.mu.Unlock()
	b.nextID++
	s := &Subscription[T]{bus: b, key: key, id: b.nextID, ch: make(chan T, n)}
	subs := b.topics[key]
	if subs == nil {
		subs = make(map[uint64]any)
		b.topics[key] = subs
	}
	subs[s.id] = s
	return s
}

// Publish delivers ev to every current subscriber of T without blocking. It returns the
// number of subscribers that received the event.
func Publish[T any](b *Bus, ev T) int { return Commit(b, nil, Of(ev)) }

// Event is an event and the type that it is published as, which may be an interface.
type Event struct {
	Type  reflect.Type
	Value any
	send  func(b *Bus) int
}

// Of is ev for the subscribers of T.
func Of[T any](ev T) Event {
	key := reflect.TypeFor[T]()
	return Event{Type: key, Value: ev, send: func(b *Bus) int { return send(b, key, ev) }}
}

// Each is every one of events for the subscribers of T.
func Each[T any](events []T) []Event {
	out := make([]Event, len(events))
	for i, ev := range events {
		out[i] = Of(ev)
	}
	return out
}

// Commit makes a change of a store's state and publishes the events of it as one, so that a
// Queue gets them together. change, nil if the state has changed already, puts the new state
// where others read it. Whoever sees it there after Queue.Take has also taken its events:
// between change and the events there is no moment in which the one is to be seen and the
// others are not to be had.
//
// change is to be no more than that, such as the Store of an atomic pointer. It must neither
// publish nor wait for a lock that is held around a Publish. Commit returns how many
// subscribers received the events, as Publish does.
func Commit(b *Bus, change func(), events ...Event) int {
	// The read lock is held across the sends so Close cannot close a channel mid-send.
	// Sends are non-blocking, so the lock is held only briefly.
	b.mu.RLock()
	defer b.mu.RUnlock()
	if change != nil {
		change()
	}
	delivered := 0
	for _, q := range b.queues {
		delivered += q.put(events)
	}
	for _, e := range events {
		delivered += e.send(b)
	}
	return delivered
}

// send gives ev to every Subscription of its type. The read lock is held.
func send[T any](b *Bus, key reflect.Type, ev T) int {
	delivered := 0
	for _, v := range b.topics[key] {
		s := v.(*Subscription[T])
		select {
		case s.ch <- ev:
			delivered++
		default:
			s.drops.Add(1)
			b.drops.Add(1)
			// The subscriber may have emptied the queue before the drop was counted, and
			// then has no receive left to notice it on. Try again: either ev gets in, or
			// the queue is full now, and what is in it is received after the count.
			select {
			case s.ch <- ev:
				delivered++
			default:
			}
		}
	}
	return delivered
}
