package bus

import (
	"reflect"
	"slices"
	"sync"
)

// DefaultQueue is how many changes wait in a Queue that is made with n <= 0.
const DefaultQueue = 1024

// Queue is one subscriber of several types of events. It gets them in the order in which they
// were published, those of one Commit together, and Take gives all that there are: after it
// nothing is to be seen in a store whose events have not been taken, if the store publishes
// with Commit.
type Queue struct {
	bus  *Bus
	wake func()
	size int

	mu       sync.Mutex
	listened map[reflect.Type]int
	changes  []Change
	// missed are the types of which an event found the queue full. Those that follow are of no
	// use any more: whoever missed one looks at what there is now.
	missed map[reflect.Type]bool
}

// Change is what one Commit published of the types that the queue listens to. It can also be the
// start or the end of an Action, or that events were missed.
type Change struct {
	Events []Event
	// Missed are types of which events did not get into the queue. Nothing says which, so each
	// may have been about anything. It comes after all that did get in.
	Missed map[reflect.Type]bool
	// Began and Ended are an Action that starts or is over with this change.
	Began, Ended *Action
}

// NewQueue is a queue that listens to nothing yet and holds up to n changes. wake is called when
// there is something to Take after there was nothing. It is called while the bus publishes, so
// it must not block, nor take a lock that a publisher may hold.
func NewQueue(b *Bus, n int, wake func()) *Queue {
	if n <= 0 {
		n = DefaultQueue
	}
	q := &Queue{bus: b, wake: wake, size: n, listened: make(map[reflect.Type]int)}
	b.mu.Lock()
	defer b.mu.Unlock()
	b.queues = append(b.queues, q)
	return q
}

// Close ends the queue. What is in it stays to be taken.
func (q *Queue) Close() {
	q.bus.mu.Lock()
	defer q.bus.mu.Unlock()
	q.bus.queues = slices.DeleteFunc(slices.Clone(q.bus.queues), func(o *Queue) bool { return o == q })
}

// Listen has the queue get events of type t from now on, until as many calls of Unlisten.
func (q *Queue) Listen(t reflect.Type) {
	q.mu.Lock()
	defer q.mu.Unlock()
	q.listened[t]++
}

// Unlisten is the end of one Listen.
func (q *Queue) Unlisten(t reflect.Type) {
	q.mu.Lock()
	defer q.mu.Unlock()
	if q.listened[t]--; q.listened[t] <= 0 {
		delete(q.listened, t)
	}
}

// Take empties the queue. It waits for each Commit that has begun, so that a state which is to
// be seen before Take has its events in what Take returns or in what it returned before.
func (q *Queue) Take() []Change {
	q.bus.mu.Lock()
	defer q.bus.mu.Unlock()
	q.mu.Lock()
	defer q.mu.Unlock()
	out := q.changes
	if q.missed != nil {
		out = append(out, Change{Missed: q.missed})
	}
	q.changes, q.missed = nil, nil
	return out
}

// put adds those of events that the queue listens to, as one change, and is 1 if they got in.
func (q *Queue) put(events []Event) int {
	q.mu.Lock()
	var c Change
	missed := false
	for _, e := range events {
		switch {
		case q.listened[e.Type] == 0:
		case q.missed[e.Type] || len(q.changes) >= q.size:
			if q.missed == nil {
				q.missed = make(map[reflect.Type]bool)
			}
			q.missed[e.Type], missed = true, true
			q.bus.drops.Add(1)
		default:
			c.Events = append(c.Events, e)
		}
	}
	if missed && len(c.Events) > 0 { // half a change is none
		for _, e := range events {
			q.missed[e.Type] = q.missed[e.Type] || q.listened[e.Type] > 0
		}
		c.Events = nil
	}
	if len(c.Events) == 0 {
		q.mu.Unlock()
		return 0
	}
	q.add(c)
	return 1
}

// add puts c at the end, however many there are. It unlocks q.mu, which the caller holds.
func (q *Queue) add(c Change) {
	first := len(q.changes) == 0
	q.changes = append(q.changes, c)
	q.mu.Unlock()
	if first {
		q.wake()
	}
}

// Action is something that takes several changes one after the other, which belong together for
// whoever shows them: a push moves refs, and the counts that follow from them are read after it.
type Action struct {
	bus *Bus
	of  func(event any) bool
}

// Begin says that until done is called each change with an event that of takes is a part of one
// action. of is called later, and so must not read what can have changed since the event. done
// may be called more than once.
func Begin(b *Bus, of func(event any) bool) (done func()) {
	a := &Action{bus: b, of: of}
	a.tell(Change{Began: a})
	return sync.OnceFunc(func() { a.tell(Change{Ended: a}) })
}

// Has reports that an event is part of the action.
func (a *Action) Has(event any) bool { return a.of(event) }

func (a *Action) tell(c Change) {
	a.bus.mu.RLock()
	defer a.bus.mu.RUnlock()
	for _, q := range a.bus.queues {
		q.mu.Lock()
		q.add(c)
	}
}
