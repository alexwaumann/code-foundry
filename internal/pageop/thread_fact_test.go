package pageop

import (
	"testing"
	"testing/synctest"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/internal/store/thread/threadtest"
)

// What a watch knows of the threads is what they are, also when it was too slow to hear of
// every change: it reads once for what it missed, and takes none of that for a change later.
func TestThreadFactAfterDroppedEvents(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		b := bus.New()
		threads := threadtest.New(b)
		threads.Put(thread.Thread{ID: "a", Name: "one"})
		gate, blocked := make(chan struct{}), false
		changes := 0
		d := Deps{Bus: b, Threads: NewThreads(threads, ThreadMessages{})}
		start := onThreadFact(d, "", func(t thread.Thread) string { return t.Name }, func(string) bool {
			if blocked {
				<-gate
			}
			return true
		})
		if err := start(t.Context(), func() { changes++ }); err != nil {
			t.Fatal(err)
		}
		want := func(when string, n int) {
			t.Helper()
			synctest.Wait()
			if changes != n {
				t.Fatalf("%s: %d changes, want %d", when, changes, n)
			}
		}
		threads.Put(thread.Thread{ID: "a", Name: "one", BusyTool: "Bash"})
		want("it works", 0)
		blocked = true
		threads.Put(thread.Thread{ID: "a", Name: "two"})
		synctest.Wait() // it is asked about this one, and hears nothing more
		for range bus.DefaultBuffer {
			threads.Put(thread.Thread{ID: "a", Name: "two", BusyTool: "Bash"})
		}
		threads.Put(thread.Thread{ID: "b", Name: "new"}) // dropped
		blocked = false
		close(gate)
		want("after the drop", 2)
		threads.Put(thread.Thread{ID: "b", Name: "new", BusyTool: "Bash"})
		want("what it missed, again", 2)
		threads.Put(thread.Thread{ID: "b", Name: "newer"})
		want("a change of what it missed", 3)
	})
}
