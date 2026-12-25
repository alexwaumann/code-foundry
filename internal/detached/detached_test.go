package detached

import (
	"context"
	"errors"
	"testing"
	"time"
)

func TestRunWaitsWhileItsCallerDoes(t *testing.T) {
	got, err := Run(t.Context(), time.Minute, "Work", "work.list", func(context.Context) (int, error) { return 7, nil })
	if got != 7 || err != nil {
		t.Errorf("Run = %d, %v, want f's result", got, err)
	}
	want := errors.New("no")
	if err := Do(t.Context(), time.Minute, "Work", "work.list", func(context.Context) error { return want }); err != want {
		t.Errorf("Do = %v, want f's error", err)
	}
}

// A caller who leaves is told that the work goes on, and where to follow it; the work goes on
// to its end, under its own limit and not the caller's.
func TestWorkGoesOnWithoutItsCaller(t *testing.T) {
	ctx, leave := context.WithCancel(t.Context())
	began, release, ended := make(chan struct{}), make(chan struct{}), make(chan error, 1)
	errc := make(chan error, 1)
	go func() {
		errc <- Do(ctx, time.Minute, "Pushing feat", "worktree.list", func(ctx context.Context) error {
			close(began)
			<-release
			ended <- ctx.Err()
			return nil
		})
	}()
	<-began
	leave()
	err := <-errc
	var left *Error
	if !errors.As(err, &left) || left.What != "Pushing feat" || left.Follow != "worktree.list" || !errors.Is(err, context.Canceled) {
		t.Fatalf("err = %v, want an Error that wraps the caller's", err)
	}
	if got, want := err.Error(), "Pushing feat goes on: worktree.list shows how it ends"; got != want {
		t.Errorf("message = %q, want %q", got, want)
	}
	close(release)
	if err := <-ended; err != nil {
		t.Errorf("the work's own context ended with its caller: %v", err)
	}
}

func TestWorkEndsAtItsOwnLimit(t *testing.T) {
	err := Do(context.Background(), 10*time.Millisecond, "Work", "work.list", func(ctx context.Context) error {
		<-ctx.Done()
		return ctx.Err()
	})
	if !errors.Is(err, context.DeadlineExceeded) {
		t.Errorf("err = %v, want the work's own deadline", err)
	}
}

// A caller who has left already still has its work done: what it set up for the work before it
// called (a claim, a flag) is the work's to undo.
func TestACallerGoneFirstHasItsWorkDone(t *testing.T) {
	ctx, leave := context.WithCancel(t.Context())
	leave()
	ran := make(chan error, 1)
	err := Do(ctx, time.Minute, "Work", "work.list", func(ctx context.Context) error {
		ran <- ctx.Err()
		return nil
	})
	if !errors.As(err, new(*Error)) && err != nil {
		t.Errorf("err = %v, want one that says the work goes on, or the work's own", err)
	}
	if err := <-ran; err != nil {
		t.Errorf("the work ran with its caller's end: %v", err)
	}
}
