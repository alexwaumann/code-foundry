package pageop_test

import (
	"testing"
	"testing/synctest"
	"time"

	"github.com/alexwaumann/code-foundry/internal/api"
	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/pageop"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

// allSubscribed says that every thread is subscribed to, once nothing is at the gate.
type allSubscribed struct {
	pageop.ThreadStore
	gate chan struct{}
}

func (a *allSubscribed) Subscribed(func(thread.Subscription) bool) bool {
	if a.gate != nil {
		<-a.gate
	}
	return true
}

// What a watch knows of the threads is what they are, also when the changes were too many for
// it to hear of each: it reads for what it missed, and takes none of that for a change later.
func TestThreadFactAfterDroppedEvents(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		d := threadDeps()
		d.store.Put(thread.Thread{ID: "a", Name: "one"})
		c := d.count()
		store := &allSubscribed{ThreadStore: c}
		d.Threads = pageop.NewThreads(store, api.ThreadMessages())
		if _, err := manager(t, d.Deps).WatchData(t.Context(), plugin.DataCall{Resource: "thread.subscriptions", Args: `{}`}); err != nil {
			t.Fatal(err)
		}
		want := func(when string, reads bool) {
			t.Helper()
			time.Sleep(time.Second) // past every pace
			synctest.Wait()
			if n := c.take(); n > 0 != reads {
				t.Fatalf("%s: %d reads, want some: %t", when, n, reads)
			}
		}
		want("at first", true)
		d.store.Put(thread.Thread{ID: "a", Name: "one", BusyTool: "Bash"})
		want("it works", false)
		gate := make(chan struct{})
		store.gate = gate
		d.store.Put(thread.Thread{ID: "a", Name: "two"})
		synctest.Wait() // it is asked about this one, and hears nothing more
		store.gate = nil
		for range bus.DefaultQueue {
			d.store.Put(thread.Thread{ID: "a", Name: "two", BusyTool: "Bash"})
		}
		d.store.Put(thread.Thread{ID: "b", Name: "new"}) // dropped
		close(gate)
		want("after the drop", true)
		d.store.Put(thread.Thread{ID: "b", Name: "new", BusyTool: "Bash"})
		want("what it missed, again", false)
		d.store.Put(thread.Thread{ID: "b", Name: "newer"})
		want("a change of what it missed", true)
	})
}
