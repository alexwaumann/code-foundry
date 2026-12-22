package operation

import (
	"context"
	"errors"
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
	j := NewJournal(bus.New(), nil)
	e := newExecutor(t, j, 1)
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
	if op.ID != j.ID(1) || !op.OK() || op.Branch != "new" || op.Summary != "done" || op.Output != "in /a\n" || op.URL != "https://x.test" || op.ProjectID != "p" {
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
	if op, err := open.Submit(t.Context(), Request{Op: Op{Kind: KindReveal}, Body: body}); err != nil || op.ID != j.ID(1) {
		t.Errorf("op = %+v, err %v", op, err)
	}
}

// What settles an operation comes after its work and before anybody hears of its end: until
// then it is running and its lane is taken, though not its worker.
func TestSettle(t *testing.T) {
	for _, tt := range []struct {
		name string
		err  error
	}{{"of one that worked", nil}, {"of one that failed", errors.New("refused")}} {
		t.Run(tt.name, func(t *testing.T) {
			j := NewJournal(bus.New(), nil)
			e := newExecutor(t, j, 1)
			worked := false
			op, err := e.Submit(t.Context(), Request{Op: Op{Kind: KindFetch}, Lane: "/a",
				Body: func(context.Context, *Run) (string, string, error) {
					worked = true
					return "done", "", tt.err
				},
				Settle: func(ctx context.Context) {
					if !worked || !e.Busy("/a") || j.Snapshot().Ops[0].State != StateRunning {
						t.Errorf("settling: worked %v, lane busy %v, op %+v", worked, e.Busy("/a"), j.Snapshot().Ops[0])
					}
					// The only worker is free for another checkout's.
					other, err := e.Submit(ctx, Request{Op: Op{Kind: KindFetch}, Lane: "/b", Body: func(context.Context, *Run) (string, string, error) { return "", "", nil }})
					if err != nil || !other.OK() {
						t.Errorf("another lane's: %+v, %v", other, err)
					}
				},
			})
			if err != nil || op.OK() != (tt.err == nil) || e.Busy("/a") {
				t.Errorf("op = %+v, err %v", op, err)
			}
		})
	}
}

// A settle ends with the executor, and one that has not begun by then never does.
func TestCloseWhileSettling(t *testing.T) {
	e := newExecutor(t, NewJournal(bus.New(), nil), 2)
	settling, working := make(chan struct{}), make(chan struct{})
	ops := make(chan Op, 2)
	submit := func(r Request) {
		op, err := e.Submit(t.Context(), r)
		if err != nil {
			t.Error(err)
		}
		ops <- op
	}
	go submit(Request{Op: Op{Kind: KindFetch, Title: "settling"}, Lane: "/a",
		Body:   func(context.Context, *Run) (string, string, error) { return "done", "", nil },
		Settle: func(ctx context.Context) { close(settling); <-ctx.Done() },
	})
	go submit(Request{Op: Op{Kind: KindFetch, Title: "working"}, Lane: "/b",
		Body: func(ctx context.Context, _ *Run) (string, string, error) {
			close(working)
			<-ctx.Done()
			return "", "", ctx.Err()
		},
		Settle: func(context.Context) { t.Error("settled an operation the executor's close ended") },
	})
	<-settling
	<-working
	e.Close()
	for range 2 {
		if op := <-ops; op.OK() != (op.Title == "settling") {
			t.Errorf("op = %+v", op)
		}
	}
}

// An ID names the same operation for good: another run of the app never gives it again.
func TestIDsOfAnotherRun(t *testing.T) {
	first, second := NewJournal(bus.New(), nil), NewJournal(bus.New(), nil)
	if first.ID(1) == second.ID(1) || first.ID(1) == first.ID(2) {
		t.Errorf("IDs %s, %s and %s", first.ID(1), first.ID(2), second.ID(1))
	}
}
