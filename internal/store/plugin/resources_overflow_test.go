package plugin_test

import (
	"context"
	"encoding/json"
	"fmt"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
)

// watchQueue is how many events a filtered resource watch buffers.
const watchQueue = 64

// overflowWatch is one filtered watch. publish sends the watch's own event or one for
// another target, and returns how many subscriptions took it.
type overflowWatch struct {
	name, args string
	publish    func(b *bus.Bus, own bool) int
}

func publishDetail(b *bus.Bus, own bool) int {
	e := gh.PullRequestDetailUpdated{Slug: "o/r", Number: 8}
	if own {
		e.Number = 7
	}
	return bus.Publish(b, e)
}

func publishBranch(b *bus.Bus, own bool) int {
	e := gh.BranchPullRequestsUpdated{Slug: "o/r", HeadRef: "other"}
	if own {
		e.HeadRef = "topic"
	}
	return bus.Publish(b, e)
}

// overflowTest runs f in a bubble for each filtered watch. There synctest.Wait returns
// only when the producer is blocked, in a read or waiting for an event, and time stands
// still, so no lease timer can cause a read.
func overflowTest(t *testing.T, f func(*testing.T, overflowWatch)) {
	for _, w := range []overflowWatch{
		{"pr.reviewers", `{"repo":"o/r","number":7,"query":"ada"}`, publishDetail},
		{"pr.detail", `{"repo":"o/r","number":7}`, publishDetail},
		{"pr.branch", `{"repo":"o/r","branch":"topic"}`, publishBranch},
	} {
		t.Run(w.name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				begin := time.Now()
				f(t, w)
				if d := time.Since(begin); d != 0 {
					t.Errorf("the watch waited %s for a timer", d)
				}
			})
		})
	}
}

// gatedReads is a provider whose reads take state when they start, then block until the
// test receives from them with finish, or their context ends.
type gatedReads struct {
	state, calls, canceled atomic.Int32
	gate                   chan struct{}
}

func (g *gatedReads) read(ctx context.Context, _ plugin.ResourceQuery) (json.RawMessage, error) {
	g.calls.Add(1)
	data := json.RawMessage(fmt.Sprint(g.state.Load()))
	select {
	case <-g.gate:
		return data, nil
	case <-ctx.Done():
		g.canceled.Add(1)
		return nil, ctx.Err()
	}
}

// finish lets the read in flight return and waits for what the producer does next.
func (g *gatedReads) finish() {
	g.gate <- struct{}{}
	synctest.Wait()
}

func (g *gatedReads) wantCalls(t *testing.T, want int32, when string) {
	t.Helper()
	if got := g.calls.Load(); got != want {
		t.Fatalf("%s: %d reads, want %d", when, got, want)
	}
}

func (w overflowWatch) open(t *testing.T, ctx context.Context, e *env) <-chan plugin.ResourceSnapshot {
	t.Helper()
	ch, err := e.m.WatchArtifactResource(ctx, "artifact", w.name, w.args)
	if err != nil {
		t.Fatal(err)
	}
	synctest.Wait()
	return ch
}

// publishOthers publishes n events for other targets and requires each to be queued.
func (w overflowWatch) publishOthers(t *testing.T, b *bus.Bus, n int) {
	t.Helper()
	for i := range n {
		if w.publish(b, false) != 1 {
			t.Fatalf("event %d of %d for another target was not queued", i+1, n)
		}
	}
}

func startGated(t *testing.T) (*env, *gatedReads) {
	g := &gatedReads{gate: make(chan struct{})}
	e := resources(t, g.read)
	e.start()
	return e, g
}

func TestResourceWatchRecoversDroppedUpdate(t *testing.T) {
	overflowTest(t, func(t *testing.T, w overflowWatch) {
		e, g := startGated(t)
		first, second := w.open(t, t.Context(), e), w.open(t, t.Context(), e)
		g.wantCalls(t, 1, "identical watches")

		w.publishOthers(t, e.m.Bus(), watchQueue)
		g.state.Store(1)
		if w.publish(e.m.Bus(), true) != 0 {
			t.Fatal("the watch's own event was not dropped")
		}
		g.finish()
		g.wantCalls(t, 2, "after the drop")
		g.finish()
		for _, ch := range []<-chan plugin.ResourceSnapshot{first, second} {
			if got := snapshot(t, ch); string(got.Data) != "1" {
				t.Fatalf("stale after the drop: %s %v", got.Data, got.Err)
			}
		}
		g.wantCalls(t, 2, "after the recovery")
	})
}

func TestResourceWatchStormCoalesces(t *testing.T) {
	overflowTest(t, func(t *testing.T, w overflowWatch) {
		e, g := startGated(t)
		w.open(t, t.Context(), e)
		// However many events each read misses, one read makes up for them.
		for n := range int32(3) {
			for range 5 * watchQueue {
				w.publish(e.m.Bus(), false)
			}
			g.finish()
			g.wantCalls(t, n+2, "during the storm")
		}
		// The recovery emptied the queue, so a full one that dropped nothing is no
		// reason to read again.
		w.publishOthers(t, e.m.Bus(), watchQueue)
		g.finish()
		g.wantCalls(t, 4, "after the storm")
	})
}

func TestResourceWatchIgnoresOtherTargets(t *testing.T) {
	overflowTest(t, func(t *testing.T, w overflowWatch) {
		e, g := startGated(t)
		w.open(t, t.Context(), e)
		g.finish()
		for range 3 {
			w.publishOthers(t, e.m.Bus(), watchQueue)
			synctest.Wait()
		}
		g.wantCalls(t, 1, "after events for other targets")
		w.publish(e.m.Bus(), true)
		synctest.Wait()
		g.wantCalls(t, 2, "after its own event")
	})
}

func TestResourceWatchCanceledDuringRecovery(t *testing.T) {
	overflowTest(t, func(t *testing.T, w overflowWatch) {
		e, g := startGated(t)
		ctx, cancel := context.WithCancel(t.Context())
		defer cancel()
		ch := w.open(t, ctx, e)
		w.publishOthers(t, e.m.Bus(), watchQueue)
		w.publish(e.m.Bus(), true)
		g.finish()
		g.wantCalls(t, 2, "after the drop")

		cancel()
		synctest.Wait()
		waitClosed(t, ch)
		if g.canceled.Load() != 1 {
			t.Fatal("the recovery read outlived its last consumer")
		}
		if n := w.publish(e.m.Bus(), true); n != 0 {
			t.Fatalf("%d subscriptions left after the last consumer", n)
		}
		g.wantCalls(t, 2, "after the last consumer left")
	})
}
