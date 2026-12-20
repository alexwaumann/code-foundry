package main

import (
	"context"
	"os"
	"path/filepath"
	"syscall"
	"testing"
	"time"
)

// waiter is a check waiting in the queue: waits is closed when it is told to wait, got
// receives its slot.
type waiter struct {
	waits chan wait
	got   chan *os.File
	errs  chan error
}

func start(t *testing.T, ctx context.Context, q queue) waiter {
	t.Helper()
	w := waiter{waits: make(chan wait, 1), got: make(chan *os.File, 1), errs: make(chan error, 1)}
	go func() {
		f, err := q.acquire(ctx, func(x wait) { w.waits <- x })
		if err != nil {
			w.errs <- err
			return
		}
		w.got <- f
	}()
	return w
}

func newQueue(t *testing.T, slots int) queue {
	return queue{lock: filepath.Join(t.TempDir(), "check.lock"), slots: slots, poll: time.Millisecond}
}

func (w waiter) slot(t *testing.T) *os.File {
	t.Helper()
	select {
	case f := <-w.got:
		t.Cleanup(func() { _ = f.Close() })
		return f
	case err := <-w.errs:
		t.Fatal(err)
	}
	return nil
}

func (w waiter) told(t *testing.T) wait {
	t.Helper()
	select {
	case x := <-w.waits:
		return x
	case f := <-w.got:
		_ = f.Close()
		t.Fatal("took a slot instead of waiting")
	case err := <-w.errs:
		t.Fatal(err)
	}
	return wait{}
}

func TestSlotsThenAQueue(t *testing.T) {
	for _, slots := range []int{1, 3} {
		q := newQueue(t, slots)
		held := make([]*os.File, slots)
		for i := range held {
			held[i] = start(t, t.Context(), q).slot(t)
		}
		late := start(t, t.Context(), q)
		if got := late.told(t); got != (wait{running: slots, ahead: 0}) {
			t.Fatalf("%d slots: told %+v", slots, got)
		}
		_ = held[slots-1].Close()
		late.slot(t)
	}
}

func TestFirstComeFirstServed(t *testing.T) {
	q := newQueue(t, 1)
	first := start(t, t.Context(), q).slot(t)
	second := start(t, t.Context(), q)
	second.told(t)
	third := start(t, t.Context(), q)
	if got := third.told(t); got != (wait{running: 1, ahead: 1}) {
		t.Fatalf("third told %+v", got)
	}
	_ = first.Close()
	select {
	case f := <-second.got:
		_ = f.Close()
	case f := <-third.got:
		_ = f.Close()
		t.Fatal("the third check went before the second")
	}
	third.slot(t)
}

// A check made before the slots holds the first slot's file with lockf(1), which is the same
// lock as flock.
func TestAnOldCheckHoldsTheFirstSlot(t *testing.T) {
	q := newQueue(t, 2)
	f, err := os.OpenFile(q.lock, os.O_RDWR|os.O_CREATE, 0o644)
	if err != nil {
		t.Fatal(err)
	}
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX); err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	second := start(t, t.Context(), q).slot(t)
	if second.Name() != q.lock+".2" {
		t.Fatalf("took %s", second.Name())
	}
	start(t, t.Context(), q).told(t)
}

// A check that died left its ticket, unlocked: the next one goes past it and removes it.
func TestADeadChecksTicketIsPassed(t *testing.T) {
	q := newQueue(t, 1)
	if err := os.MkdirAll(q.dir(), 0o755); err != nil {
		t.Fatal(err)
	}
	dead := filepath.Join(q.dir(), "00000000000000000001-1-1")
	if err := os.WriteFile(dead, nil, 0o644); err != nil {
		t.Fatal(err)
	}
	start(t, t.Context(), q).slot(t)
	if _, err := os.Stat(dead); !os.IsNotExist(err) {
		t.Fatalf("the dead ticket is still there: %v", err)
	}
}

func TestAWaitEndedLeavesNoTicket(t *testing.T) {
	q := newQueue(t, 1)
	start(t, t.Context(), q).slot(t)
	ctx, cancel := context.WithCancel(t.Context())
	w := start(t, ctx, q)
	w.told(t)
	cancel()
	if err := <-w.errs; err != context.Canceled {
		t.Fatalf("got %v", err)
	}
	entries, err := os.ReadDir(q.dir())
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 0 {
		t.Fatalf("left %v", entries)
	}
}

func TestShare(t *testing.T) {
	for _, tc := range []struct{ cores, running, set, want int }{
		{18, 1, 0, 18},
		{18, 2, 0, 9},
		{18, 3, 0, 6},
		{12, 3, 0, 4},
		{2, 3, 0, 1},
		{18, 0, 0, 18},
		{18, 3, 12, 12},
	} {
		if got := share(tc.cores, tc.running, tc.set); got != tc.want {
			t.Errorf("share(%d, %d, %d) = %d, want %d", tc.cores, tc.running, tc.set, got, tc.want)
		}
	}
}

// The slot just taken is counted with the others: a check alone is one of one.
func TestRunningCountsTheSlotJustTaken(t *testing.T) {
	q := newQueue(t, 3)
	start(t, t.Context(), q).slot(t)
	if got := q.running(); got != 1 {
		t.Fatalf("running = %d", got)
	}
	start(t, t.Context(), q).slot(t)
	if got := q.running(); got != 2 {
		t.Fatalf("running = %d", got)
	}
}
