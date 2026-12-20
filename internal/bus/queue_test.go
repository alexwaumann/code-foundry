package bus

import (
	"fmt"
	"reflect"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
)

type (
	moved  struct{ n int }
	staged struct{ n int }
	other  struct{}
)

// said is what was taken: the events of each change, "!" and the types of those that were missed.
func said(changes []Change) string {
	var out []string
	for _, c := range changes {
		var events []string
		for _, e := range c.Events {
			events = append(events, fmt.Sprint(e.Type.Name(), e.Value))
		}
		for t := range c.Missed {
			events = append(events, "!"+t.Name())
		}
		slices.Sort(events)
		switch {
		case c.Began != nil:
			events = append(events, "begins")
		case c.Ended != nil:
			events = append(events, "ends")
		}
		out = append(out, strings.Join(events, " "))
	}
	return strings.Join(out, ", ")
}

func TestQueue(t *testing.T) {
	for name, tc := range map[string]struct {
		do    func(b *Bus)
		want  string
		wakes int32
	}{
		"nothing": {func(*Bus) {}, "", 0},
		"in the order in which they were published": {func(b *Bus) {
			Publish(b, moved{1})
			Publish(b, staged{2})
			Publish(b, moved{3})
		}, "moved{1}, staged{2}, moved{3}", 1},
		"together":                {func(b *Bus) { Commit(b, nil, Of(moved{1}), Of(other{}), Of(staged{1})) }, "moved{1} staged{1}", 1},
		"only what it listens to": {func(b *Bus) { Publish(b, other{}) }, "", 0},
		"an action": {func(b *Bus) {
			done := Begin(b, func(any) bool { return true })
			Publish(b, moved{1})
			done()
			done()
		}, "begins, moved{1}, ends", 1},
		"more than it holds": {func(b *Bus) {
			for n := range 5 {
				Publish(b, moved{n})
			}
		}, "moved{0}, moved{1}, moved{2}, !moved", 1},
		"the rest of a type of which one was missed, and of no other": {func(b *Bus) {
			for n := range 3 {
				Publish(b, staged{n})
			}
			Publish(b, moved{4})
		}, "staged{0}, staged{1}, staged{2}, !moved", 1},
		"no half of a change": {func(b *Bus) {
			for n := range 3 {
				Publish(b, staged{n})
			}
			Commit(b, nil, Of(moved{4}), Of(staged{4}))
		}, "staged{0}, staged{1}, staged{2}, !moved !staged", 1},
		"the end of an action, however full": {func(b *Bus) {
			done := Begin(b, func(any) bool { return true })
			for n := range 4 {
				Publish(b, moved{n})
			}
			done()
		}, "begins, moved{0}, moved{1}, ends, !moved", 1},
	} {
		t.Run(name, func(t *testing.T) {
			b := New()
			var wakes atomic.Int32
			q := NewQueue(b, 3, func() { wakes.Add(1) })
			q.Listen(reflect.TypeFor[moved]())
			q.Listen(reflect.TypeFor[moved]())
			q.Unlisten(reflect.TypeFor[moved]())
			q.Listen(reflect.TypeFor[staged]())
			tc.do(b)
			if got := said(q.Take()); got != tc.want {
				t.Errorf("took %q, want %q", got, tc.want)
			}
			if got := wakes.Load(); got != tc.wakes {
				t.Errorf("woken %d times, want %d", got, tc.wakes)
			}
			Publish(b, moved{9})
			if got := said(q.Take()); got != "moved{9}" || wakes.Load() != tc.wakes+1 {
				t.Errorf("then took %q, woken %d times", got, wakes.Load())
			}
			q.Close()
			Publish(b, moved{10})
			if got := said(q.Take()); got != "" {
				t.Errorf("closed, it took %q", got)
			}
		})
	}
}

// Whoever sees a state after Take has taken its event, however the two race.
func TestTakeHasWhatIsToBeSeen(t *testing.T) {
	b := New()
	q := NewQueue(b, 0, func() {})
	q.Listen(reflect.TypeFor[moved]())
	var state atomic.Int64
	done := make(chan struct{})
	go func() {
		defer close(done)
		for n := range 20000 {
			Commit(b, func() { state.Store(int64(n)) }, Of(moved{n}))
		}
	}()
	heard := 0
	for over := false; !over; {
		select {
		case <-done:
			over = true
		default:
		}
		seen := int(state.Load())
		for _, c := range q.Take() {
			for _, e := range c.Events {
				heard = e.Value.(moved).n
			}
			if c.Missed != nil {
				// Nothing says how far it goes, and whoever took it looks again: now, since
				// more may have been missed between the look above and Take.
				heard = int(state.Load())
			}
		}
		if heard < seen {
			t.Fatalf("saw %d, and had heard of %d", seen, heard)
		}
	}
}

func TestCommitIsForEverySubscriber(t *testing.T) {
	b := New()
	sub := Subscribe[moved](b, 1)
	defer sub.Close()
	state := 0
	if got := Commit(b, func() { state = 1 }, Of(moved{1}), Of(staged{1})); got != 1 {
		t.Errorf("%d got the events, want 1", got)
	}
	if got := <-sub.C(); got.n != state {
		t.Errorf("got %v at state %d", got, state)
	}
}
