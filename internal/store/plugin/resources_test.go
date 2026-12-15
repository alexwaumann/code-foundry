package plugin_test

import (
	"context"
	"errors"
	"sync/atomic"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func snapshot(t *testing.T, ch <-chan plugin.ResourceSnapshot) plugin.ResourceSnapshot {
	t.Helper()
	select {
	case v, ok := <-ch:
		if !ok {
			t.Fatal("unexpected end of subscription")
		}
		return v
	case <-time.After(3 * time.Second):
		t.Fatal("no resource update")
		return plugin.ResourceSnapshot{}
	}
}
func waitClosed(t *testing.T, ch <-chan plugin.ResourceSnapshot) {
	t.Helper()
	select {
	case _, ok := <-ch:
		if ok {
			t.Fatal("unexpected late snapshot")
		}
	case <-time.After(3 * time.Second):
		t.Fatal("subscription was retained")
	}
}

// What a mounted page may follow, and how its watch ends: with its tab, or with the plugin.
func TestResourceWatch(t *testing.T) {
	var calls atomic.Int32
	e := withBranches(t, func(context.Context, pageapi.PRBranchArgs) (value, error) {
		n := calls.Add(1)
		if n == 2 {
			return value{}, errors.New("temporary outage")
		}
		return value{N: n}, nil
	})
	board, detail, w, _ := e.frontendCalls()
	board, detail = following(board, "test.branch", branchArgs), following(detail, "test.branch", branchArgs)
	for _, edit := range []func(*plugin.FrontendCall){
		func(q *plugin.FrontendCall) { q.Command = "test.other" },
		func(q *plugin.FrontendCall) { q.ReadOnly = false },
	} {
		req := board
		edit(&req)
		if _, err := e.m.WatchFrontendResource(t.Context(), req); !errors.Is(err, plugin.ErrFailedPrecondition) {
			t.Fatalf("accepted %+v: %v", req, err)
		}
	}
	if calls.Load() != 0 {
		t.Fatal("a refused read reached the host")
	}
	first, err := e.m.WatchFrontendResource(t.Context(), board)
	if err != nil {
		t.Fatal(err)
	}
	wantValue(t, "the first page", first, 1)
	second, err := e.m.WatchFrontendResource(t.Context(), detail)
	if err != nil {
		t.Fatal(err)
	}
	wantValue(t, "the second page", second, 1)
	e.touch("topic")
	for _, ch := range []<-chan plugin.ResourceSnapshot{first, second} {
		wantFailure(t, snapshot(t, ch), pageapi.Failed, "temporary outage")
	}
	w.cancel()
	waitClosed(t, second)
	e.touch("topic")
	wantValue(t, "the page that stayed", first, 3)
	if _, err := e.m.Disable(t.Context(), "demo"); err != nil {
		t.Fatal(err)
	}
	waitClosed(t, first)
}

func TestResourceLimits(t *testing.T) {
	var calls atomic.Int32
	e := withBranches(t, numbered(&calls))
	board, _, _, _ := e.frontendCalls()
	board = following(board, "test.branch", branchArgs)
	for range 16 {
		if _, err := e.m.WatchFrontendResource(t.Context(), board); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := e.m.WatchFrontendResource(t.Context(), board); !errors.Is(err, plugin.ErrFailedPrecondition) {
		t.Fatalf("limit ignored: %v", err)
	}
}

// A prefetch is for what a page may read and the host can keep. It is none of the calls that a
// page may make in a second, and answers with nothing.
func TestFrontendPrefetch(t *testing.T) {
	var calls atomic.Int32
	e := withBranches(t, numbered(&calls))
	board, _, _, _ := e.frontendCalls()
	board = following(board, "test.branch", branchArgs)
	ahead := board
	ahead.Prefetch = true
	for name, edit := range map[string]func(*plugin.FrontendCall){
		"an operation the page does not have": func(q *plugin.FrontendCall) { q.Command = "test.other" },
		"an action":                           func(q *plugin.FrontendCall) { q.ReadOnly = false },
		"wrong arguments":                     func(q *plugin.FrontendCall) { q.ArgsJSON = `{}` },
		"another document":                    func(q *plugin.FrontendCall) { q.Binding = "other" },
	} {
		req := ahead
		edit(&req)
		if _, err := e.m.CallFrontend(t.Context(), req); err == nil {
			t.Errorf("prefetched %s", name)
		}
	}
	for range 100 {
		if got, err := e.m.CallFrontend(t.Context(), ahead); err != nil || got.JSON != nil {
			t.Fatal(got, err)
		}
	}
	if got, err := e.m.CallFrontend(t.Context(), board); err != nil || string(got.JSON) != `{"n":1}` || calls.Load() != 1 {
		t.Fatalf("%s %v after %d reads", got.JSON, err, calls.Load())
	}
}
