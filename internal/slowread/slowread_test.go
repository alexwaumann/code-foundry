package slowread

import (
	"context"
	"errors"
	"testing"
	"testing/synctest"
	"time"
)

// What stands in line does not use up its time, however often and however long.
func TestLimit(t *testing.T) {
	const limit = 15 * time.Second
	for _, tc := range []struct {
		name string
		work func(ctx context.Context)
		want time.Duration
	}{
		{"no line", func(context.Context) {}, limit},
		{"one", func(ctx context.Context) {
			time.Sleep(10 * time.Second)
			turn := InLine(ctx)
			time.Sleep(time.Minute)
			turn()
			turn()
		}, time.Minute + limit},
		{"one after the other", func(ctx context.Context) {
			for range 3 {
				turn := InLine(ctx)
				time.Sleep(20 * time.Second)
				turn()
				time.Sleep(time.Second)
			}
		}, time.Minute + limit},
		{"two at a time", func(ctx context.Context) {
			first, second := InLine(ctx), InLine(ctx)
			time.Sleep(20 * time.Second)
			first()
			time.Sleep(20 * time.Second)
			second()
		}, 40*time.Second + limit},
	} {
		t.Run(tc.name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				began := time.Now()
				ctx, cancel := WithLimit(t.Context(), limit)
				defer cancel()
				// What a read starts with the context ends with it, for the same reason.
				inner, stop := context.WithCancel(ctx)
				defer stop()
				tc.work(inner)
				if err := ctx.Err(); err != nil {
					t.Fatalf("it ended at its work: %v", err)
				}
				<-inner.Done()
				if got := time.Since(began); got != tc.want {
					t.Errorf("it had %s, want %s", got, tc.want)
				}
				if !errors.Is(ctx.Err(), context.DeadlineExceeded) || !errors.Is(inner.Err(), context.DeadlineExceeded) {
					t.Errorf("it ended with %v, and what it started with %v", ctx.Err(), inner.Err())
				}
			})
		})
	}
}

// Who asked can leave at any time, also when the work is in line.
func TestLimitEndsWithWhoAsked(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		asker, leave := context.WithCancel(t.Context())
		ctx, cancel := WithLimit(asker, time.Second)
		defer cancel()
		turn := InLine(ctx)
		leave()
		<-ctx.Done()
		turn()
		if !errors.Is(ctx.Err(), context.Canceled) {
			t.Errorf("ended with %v", ctx.Err())
		}
	})
}

// The deadline is told as it stands, so that a time of its own that some work has is not taken for
// the shorter one.
func TestLimitTellsItsDeadline(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		ctx, cancel := WithLimit(t.Context(), time.Minute)
		defer cancel()
		if at, ok := ctx.Deadline(); !ok || time.Until(at) != time.Minute {
			t.Errorf("the deadline is %v, %t", at, ok)
		}
		turn := InLine(ctx)
		if at, ok := ctx.Deadline(); ok {
			t.Errorf("in line the deadline is %v", at)
		}
		time.Sleep(time.Hour)
		turn()
		if at, ok := ctx.Deadline(); !ok || time.Until(at) != time.Minute {
			t.Errorf("after the line the deadline is %v, %t", at, ok)
		}
	})
}
