package pageop_test

import (
	"encoding/json"
	"testing"
	"testing/synctest"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/request"
	"github.com/alexwaumann/code-foundry/internal/store/terminal"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// queue is a queue with these requests.
type queue struct {
	all []request.Request
	// free are the "thread terminal" pairs that a thread reads without asking.
	free map[string]bool
}

func (q *queue) ReadsFreely(thread string, t terminal.Terminal) bool { return q.free[thread+" "+t.ID] }

func (q *queue) List(id string) (out []request.Request) {
	for _, r := range q.all {
		if id == "" || r.Thread == id {
			out = append(out, r)
		}
	}
	return out
}

func TestRequestList(t *testing.T) {
	d := threadDeps()
	d.store.Put(thread.Thread{ID: "s-1"})
	at := time.Date(2026, 12, 24, 9, 0, 0, 0, time.UTC)
	d.Requests = &queue{all: []request.Request{
		{ID: "rq-1", State: request.Pending, CreatedAt: at, Ask: request.Ask{
			Thread: "s-1", Action: "terminal.new", Title: "Run this command outside the sandbox?", Summary: "Run make", Command: "make",
			Reason: "to build", Note: "Runs in ~/x.", InThread: true, Run: &request.Run{Argv: []string{"make"}, Cwd: "/x"},
		}},
		{ID: "rq-2", State: request.Running, CreatedAt: at, TerminalID: "t-1", Ask: request.Ask{Thread: "s-2", Action: "terminal.new", Title: "T", Summary: "S"}},
	}}
	m := manager(t, d.Deps)
	want := []pageapi.UserRequest{
		{ID: "rq-1", ThreadID: "s-1", Action: "terminal.new", State: "pending", Title: "Run this command outside the sandbox?", Summary: "Run make", Command: "make",
			Reason: "to build", Note: "Runs in ~/x.", InThread: true, CreatedAt: at},
		{ID: "rq-2", ThreadID: "s-2", Action: "terminal.new", State: "running", Title: "T", Summary: "S", TerminalID: "t-1", CreatedAt: at},
	}
	equal(t, "all of them", read[pageapi.RequestListResult](t, m, "request.list", `{}`).Items, want)
	equal(t, "a thread's", read[pageapi.RequestListResult](t, m, "request.list", `{"thread":"s-1"}`).Items, want[:1])
	if v := m.ReadArtifactResource(t.Context(), "request.list", `{"thread":"s-9"}`); plugin.ReadErrorCode(v.Err) != pageapi.NotFound {
		t.Errorf("of no thread: %s %v", v.Data, v.Err)
	}
}

func TestRequestListIsFollowed(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		d, q := threadDeps(), &queue{}
		d.store.Put(thread.Thread{ID: "s-1"})
		d.Requests = q
		m := manager(t, d.Deps)
		values, err := m.WatchData(t.Context(), plugin.DataCall{Resource: "request.list", Args: `{"thread":"s-1"}`})
		if err != nil {
			t.Fatal(err)
		}
		count := func() int {
			t.Helper()
			synctest.Wait()
			var got pageapi.RequestListResult
			v := <-values
			if err := json.Unmarshal(v.Data, &got); err != nil {
				t.Fatal(err, v.Err)
			}
			return len(got.Items)
		}
		if n := count(); n != 0 {
			t.Fatalf("%d at first", n)
		}
		q.all = []request.Request{{ID: "rq-1", State: request.Pending, CreatedAt: time.Now(), Ask: request.Ask{Thread: "s-1", Action: "terminal.new", Title: "T", Summary: "S"}}}
		bus.Publish(d.Bus, request.Changed{Thread: "s-1"})
		if n := count(); n != 1 {
			t.Errorf("%d once it asked, want 1", n)
		}
	})
}
