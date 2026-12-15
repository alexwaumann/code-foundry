package operation

import (
	"context"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
)

func newExecutor(t *testing.T, j *Journal, workers int) *Executor {
	e := NewExecutor(ExecutorOptions{Journal: j, Workers: workers, Timeouts: map[Kind]time.Duration{KindFetch: time.Minute, KindReveal: time.Minute}})
	t.Cleanup(e.Close)
	return e
}

// A body that takes another branch than the request's, and a Finished hook that runs
// before the result is handed over, with the lane already free.
func TestSubmit(t *testing.T) {
	e := newExecutor(t, NewJournal(bus.New(), nil), 1)
	var hooked Op
	op, err := e.Submit(t.Context(), Request{
		Op: Op{Kind: KindFetch, Title: "Fetch a", WorktreePath: "/a", ProjectID: "p", Branch: "old"}, Lane: "/a",
		Body: func(_ context.Context, r *Run) (string, string, error) {
			if !e.Busy("/a") || e.Busy("/b") {
				t.Errorf("while running: Busy(/a) = %v, Busy(/b) = %v", e.Busy("/a"), e.Busy("/b"))
			}
			r.Note("in %s", r.Dir)
			r.Branch = "new"
			return "done", "https://x.test", nil
		},
		Finished: func(o Op) {
			hooked = o
			if e.Busy("/a") {
				t.Error("the lane is busy after its op finished")
			}
		},
	})
	if err != nil || op != hooked {
		t.Fatalf("op = %+v, err %v, hook got %+v", op, err, hooked)
	}
	if op.ID != "op-1" || !op.OK() || op.Branch != "new" || op.Summary != "done" || op.Output != "in /a\n" || op.URL != "https://x.test" || op.ProjectID != "p" {
		t.Errorf("op = %+v", op)
	}
}

// A refused request records nothing and takes no ID.
func TestClosedExecutor(t *testing.T) {
	j := NewJournal(bus.New(), nil)
	closed, open := newExecutor(t, j, 1), newExecutor(t, j, 1)
	closed.Close()
	body := func(context.Context, *Run) (string, string, error) { return "", "", nil }
	if _, err := closed.Submit(t.Context(), Request{Op: Op{Kind: KindFetch}, Lane: "/a", Body: body}); err != ErrClosed {
		t.Errorf("err = %v, want ErrClosed", err)
	}
	if closed.Busy("/a") || len(j.Snapshot().Ops) != 0 {
		t.Errorf("a refused request left something behind: %+v", j.Snapshot().Ops)
	}
	if op, err := open.Submit(t.Context(), Request{Op: Op{Kind: KindReveal}, Body: body}); err != nil || op.ID != "op-1" {
		t.Errorf("op = %+v, err %v", op, err)
	}
}
