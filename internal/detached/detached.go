// Package detached runs work that must not stop halfway when whoever asked for it leaves: a
// repository that GitHub has made and nothing pushed to yet, a branch that its pull requests have
// left and that is still there, a checkout with half its files deleted. Its caller waits for it
// while it is there; once it leaves, the work goes on to its end under a limit of its own, and the
// caller is told so (Error).
package detached

import (
	"context"
	"fmt"
	"time"
)

// Error is what a caller gets that stopped waiting for work that goes on: a page whose call took
// longer than the host gives it, a CLI that was interrupted. A page's code is running.
type Error struct {
	// What goes on, as "Push my-branch".
	What string
	// Follow is the read of a page that shows how it ends, as "worktree.list".
	Follow string
	// Err is why the caller stopped waiting: its context's error.
	Err error
}

func (e *Error) Error() string {
	return fmt.Sprintf("%s goes on: %s shows how it ends", e.What, e.Follow)
}

func (e *Error) Unwrap() error { return e.Err }

// Left is the Error of a caller whose ctx has ended, for work that goes on without it.
func Left(ctx context.Context, what, follow string) error {
	return &Error{What: what, Follow: follow, Err: ctx.Err()}
}

// Run runs f to its end, or for limit, whichever comes first, and waits for it while ctx lasts.
// Once ctx ends first, it returns an Error and f goes on. f runs once whatever ctx is, also when
// it has ended already: so what a caller sets up for f before Run, such as a claim, f undoes, and
// nothing that the caller began is left halfway. f gets ctx's values, so what ctx carries has to
// outlast the caller: a lock that the caller holds does not.
func Run[T any](ctx context.Context, limit time.Duration, what, follow string, f func(context.Context) (T, error)) (T, error) {
	type result struct {
		v   T
		err error
	}
	done := make(chan result, 1)
	own, cancel := context.WithTimeout(context.WithoutCancel(ctx), limit)
	go func() {
		defer cancel()
		v, err := f(own)
		done <- result{v, err}
	}()
	select {
	case r := <-done:
		return r.v, r.err
	case <-ctx.Done():
		select {
		case r := <-done: // it ended as the caller left
			return r.v, r.err
		default:
		}
		var zero T
		return zero, Left(ctx, what, follow)
	}
}

// Do is Run for work with no result.
func Do(ctx context.Context, limit time.Duration, what, follow string, f func(context.Context) error) error {
	_, err := Run(ctx, limit, what, follow, func(ctx context.Context) (struct{}, error) { return struct{}{}, f(ctx) })
	return err
}
