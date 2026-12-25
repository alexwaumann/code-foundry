package gh

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sync/atomic"
	"testing"
)

// offlineRig is a store whose poll GitHub answers and whose PullRequest reads fail as a
// network that is not there does; it starts offline when asked.
func offlineRig(t *testing.T, offline bool) (*Store, *fakeRunner, *atomic.Bool) {
	t.Helper()
	g := newFakeGitHub()
	g.setRepo("o/r", &fakeRepo{branch: "main", sha: "s1"})
	f := &fakeRunner{}
	down := &atomic.Bool{}
	f.setDoc(func(op, doc string, vars map[string]any) (json.RawMessage, error) {
		if op == "PullRequest" || down.Load() {
			return nil, fmt.Errorf("%w: dial tcp: no route to host", ErrNetwork)
		}
		return g.respond(op, doc, vars)
	})
	opts := testOptions(openTestDB(t), f, nil)
	opts.Presence = func() Presence { return PresenceForeground }
	s, err := New(context.Background(), opts)
	if err != nil {
		t.Fatal(err)
	}
	if offline {
		s.SetOnline(false)
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		defer close(done)
		_ = s.Run(ctx)
	}()
	t.Cleanup(func() {
		cancel()
		<-done
	})
	return s, f, down
}

// TestOfflineWaitsForTheNetwork: offline, a read the user waits for is tried; once the
// network is back the poll, due since the start, runs at once (TestOfflineSchedule: that it
// did not run before).
func TestOfflineWaitsForTheNetwork(t *testing.T) {
	s, f, _ := offlineRig(t, true)
	if _, err := s.PullRequest(context.Background(), "o/r", 1); !errors.Is(err, ErrNetwork) {
		t.Fatalf("asked read offline: err = %v, want it tried (ErrNetwork)", err)
	}
	if n := f.count("PullRequest"); n != 1 {
		t.Fatalf("asked read offline asked GitHub %d times, want 1", n)
	}
	s.SetOnline(true)
	waitFor(t, "a poll once the network is back", func() bool { return f.count("Poll") == 1 })
}

// TestOfflineFailureIsNoFailure: what fails while the Mac is offline sets no pause and counts
// no failure, so the next asked read is tried at once and the backoff starts from nothing.
func TestOfflineFailureIsNoFailure(t *testing.T) {
	s, f, _ := offlineRig(t, true)
	for i := range 2 {
		if _, err := s.PullRequest(context.Background(), "o/r", 1); !errors.Is(err, ErrNetwork) {
			t.Fatalf("read %d: err = %v, want it tried", i, err)
		}
	}
	if n := f.count("PullRequest"); n != 2 {
		t.Fatalf("asked GitHub %d times, want both reads tried", n)
	}
	s.mu.Lock()
	paused, failures := s.pausedLocked(), s.globalFailures
	s.mu.Unlock()
	if paused != nil || failures != 0 {
		t.Fatalf("pause %v, failures %d: want none", paused, failures)
	}
}

// TestOfflinePollFailureShowsNothing: the network goes while a poll asks: the poll's failure
// shows no error and counts nothing, and it polls again once the network is back.
func TestOfflinePollFailureShowsNothing(t *testing.T) {
	s, f, down := offlineRig(t, false)
	waitFor(t, "the first poll", func() bool { return f.count("Poll") == 1 })
	before := s.Snapshot().Poll.LastError
	s.SetOnline(false)
	down.Store(true)
	// One that was already asking when the network went: its failure is no failure.
	if err := s.pollFailed(context.Background(), s.config(), fmt.Errorf("%w: dial tcp", ErrNetwork), false); err == nil {
		t.Fatal("pollFailed returned nil")
	}
	s.mu.Lock()
	failures := s.pollFailures
	s.mu.Unlock()
	if got := s.Snapshot().Poll.LastError; failures != 0 || got != before {
		t.Fatalf("failures %d, LastError %q: want none and %q", failures, got, before)
	}
	down.Store(false)
	s.SetOnline(true)
	waitFor(t, "a poll once the network is back", func() bool { return f.count("Poll") == 2 })
}

// TestOfflineSchedule: offline, the worker picks only a job someone waits for: not the poll
// that is due, nor a background job; online again it picks the poll.
func TestOfflineSchedule(t *testing.T) {
	s, err := New(context.Background(), testOptions(openTestDB(t), &fakeRunner{}, nil))
	if err != nil {
		t.Fatal(err)
	}
	if j, wait := s.next(); j == nil || j.kind != jobPoll || wait > 0 {
		t.Fatalf("online at start: next = %v, %v; want the poll, due", j, wait)
	}
	s.SetOnline(false)
	if j, _ := s.next(); j != nil {
		t.Fatalf("offline: next = %+v, want nothing", j)
	}
	if err := s.submitBackground(&job{kind: jobFunc, id: "bg", run: func(context.Context) (any, error) { return nil, nil }}); err != nil {
		t.Fatal(err)
	}
	if j, _ := s.next(); j != nil {
		t.Fatalf("offline with a background job queued: next = %+v, want nothing", j)
	}
	asked := &job{kind: jobFunc, id: "asked", run: func(context.Context) (any, error) { return nil, nil }}
	s.mu.Lock()
	s.enqueueLocked(asked, make(chan jobResult, 1))
	s.mu.Unlock()
	if j, wait := s.next(); j != asked || wait > 0 {
		t.Fatalf("offline with an asked job queued: next = %+v, %v; want it, now", j, wait)
	}
	s.SetOnline(true)
	if j, wait := s.next(); j == nil || j.id != "bg" || wait > 0 {
		t.Fatalf("online again: next = %+v, %v; want the background job", j, wait)
	}
}
