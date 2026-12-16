package operation

import (
	"context"
	"errors"
	"fmt"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/bus"
)

// The last Git operation that ended in a directory stays, however many others ended since.
func TestLastPerDirectory(t *testing.T) {
	j := NewJournal(bus.New(), nil)
	e := newExecutor(t, j, 1)
	run := func(kind Kind, dir string, err error) Op {
		t.Helper()
		op, serr := e.Submit(t.Context(), Request{Op: Op{Kind: kind, WorktreePath: dir}, Body: func(context.Context, *Run) (string, string, error) { return "", "", err }})
		if serr != nil {
			t.Fatal(serr)
		}
		return op
	}
	run(KindFetch, "/a", nil)
	failed := run(KindFetch, "/a", errors.New("no remote"))
	run(KindFetch, "/b", nil)
	for range KeepFinished + 1 {
		run(KindReveal, "/a", nil)
	}
	s := j.Snapshot()
	if len(s.Last) != 2 || s.Last[0].WorktreePath != "/b" || s.Last[1] != failed {
		t.Fatalf("last = %+v", s.Last)
	}
	if len(s.Ops) != KeepFinished || s.Ops[0].Kind != KindReveal {
		t.Errorf("%d ops, the newest %v", len(s.Ops), s.Ops[0].Kind)
	}
	for i := range KeepLast {
		run(KindFetch, fmt.Sprint("/many/", i), nil)
	}
	if l := j.Snapshot().Last; len(l) != KeepLast || l[KeepLast-1].WorktreePath != "/many/0" {
		t.Errorf("%d directories, the oldest %s", len(l), l[len(l)-1].WorktreePath)
	}
}

type runnerFunc func(context.Context, Cmd) Result

func (f runnerFunc) Run(ctx context.Context, c Cmd) Result { return f(ctx, c) }

// The snapshot has a running op's transcript so far, and each change of it is announced.
func TestOutputWhileRunning(t *testing.T) {
	b := bus.New()
	sub := bus.Subscribe[OutputChanged](b, 8)
	defer sub.Close()
	j := NewJournal(b, nil)
	var during, after string
	e := NewExecutor(ExecutorOptions{Journal: j, Workers: 1, Runner: runnerFunc(func(context.Context, Cmd) Result {
		during = j.Snapshot().Ops[0].Output
		return Result{Combined: "up to date\n"}
	})})
	t.Cleanup(e.Close)
	op, err := e.Submit(t.Context(), Request{Op: Op{Kind: KindFetch, WorktreePath: "/a"}, Body: func(ctx context.Context, r *Run) (string, string, error) {
		_, err := r.Exec(ctx, Cmd{Name: "git", Args: []string{"fetch"}})
		after = j.Snapshot().Ops[0].Output
		return "", "", err
	}})
	if err != nil {
		t.Fatal(err)
	}
	if during != "$ git fetch\n" || after != "$ git fetch\nup to date\n" || op.Output != after {
		t.Errorf("during %q, after %q, in the end %q", during, after, op.Output)
	}
	if len(sub.C()) != 2 || (<-sub.C()).ID != op.ID {
		t.Errorf("%d announcements, want 2 of %s", len(sub.C()), op.ID)
	}
}
