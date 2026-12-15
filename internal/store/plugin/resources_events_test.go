package plugin_test

import (
	"context"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// gatedReads are reads that take state when they start, then block until the test receives
// from them with finish, or their context ends.
type gatedReads struct {
	state, calls, canceled atomic.Int32
	gate                   chan struct{}
}

func (g *gatedReads) read(ctx context.Context, _ pageapi.PRBranchArgs) (value, error) {
	g.calls.Add(1)
	v := value{N: g.state.Load()}
	select {
	case <-g.gate:
		return v, nil
	case <-ctx.Done():
		g.canceled.Add(1)
		return value{}, ctx.Err()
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

// gatedTest runs f in a bubble. There synctest.Wait returns only when the producer is
// blocked, in a read or waiting for an event, and time stands still, so no timer can cause
// a read.
func gatedTest(t *testing.T, f func(*testing.T, *env, *gatedReads)) {
	synctest.Test(t, func(t *testing.T) {
		begin := time.Now()
		g := &gatedReads{gate: make(chan struct{})}
		e := withBranches(t, g.read)
		e.start()
		f(t, e, g)
		if d := time.Since(begin); d != 0 {
			t.Errorf("the watch waited %s for a timer", d)
		}
	})
}

func TestResourceWatchStormCoalesces(t *testing.T) {
	gatedTest(t, func(t *testing.T, e *env, g *gatedReads) {
		first, second := e.follow(t.Context(), "test.branch", branchArgs), e.follow(t.Context(), "test.branch", branchArgs)
		synctest.Wait()
		g.wantCalls(t, 1, "identical watches")
		// However many events come during a read, dropped or not, one read makes up for them.
		for n := range int32(3) {
			g.state.Store(n + 1)
			for range 5 * bus.DefaultBuffer {
				e.touch("topic")
			}
			synctest.Wait()
			g.finish()
			g.wantCalls(t, n+2, "during the storm")
		}
		g.finish()
		g.wantCalls(t, 4, "after the storm")
		for _, ch := range []<-chan plugin.ResourceSnapshot{first, second} {
			wantValue(t, "a page after the storm", ch, 3)
		}
	})
}

func TestResourceWatchIgnoresOtherTargets(t *testing.T) {
	gatedTest(t, func(t *testing.T, e *env, g *gatedReads) {
		e.follow(t.Context(), "test.branch", branchArgs)
		synctest.Wait()
		g.finish()
		for range 3 * bus.DefaultBuffer {
			if e.touch("other") != 1 {
				t.Fatal("an event for another target was not delivered")
			}
			synctest.Wait()
		}
		g.wantCalls(t, 1, "after events for other targets")
		e.touch("topic")
		synctest.Wait()
		g.wantCalls(t, 2, "after its own event")
	})
}

func TestResourceWatchCanceledDuringRecovery(t *testing.T) {
	gatedTest(t, func(t *testing.T, e *env, g *gatedReads) {
		ctx, cancel := context.WithCancel(t.Context())
		defer cancel()
		ch := e.follow(ctx, "test.branch", branchArgs)
		synctest.Wait()
		e.touch("topic")
		synctest.Wait()
		g.finish()
		g.wantCalls(t, 2, "after the event")

		cancel()
		synctest.Wait()
		waitClosed(t, ch)
		if g.canceled.Load() != 1 {
			t.Fatal("the read outlived its last consumer")
		}
		if n := e.touch("topic"); n != 0 {
			t.Fatalf("%d subscriptions left after the last consumer", n)
		}
		g.wantCalls(t, 2, "after the last consumer left")
	})
}
