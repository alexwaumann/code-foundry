package project

import (
	"context"
	"errors"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/repolock"
)

// handTimer is the fetch loop's timer, which goes off only when a test says so.
type handTimer struct {
	c     chan time.Time
	mu    sync.Mutex
	waits time.Duration // what it was last set to
}

func (h *handTimer) C() <-chan time.Time { return h.c }
func (h *handTimer) Stop()               {}
func (h *handTimer) Reset(d time.Duration) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.waits = d
}

func (h *handTimer) set() time.Duration {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.waits
}

// fetchGate counts the fetch loop's fetches, and has each wait for a token and end with its
// error when it has tokens.
type fetchGate struct {
	next   Runner
	began  chan struct{}
	tokens chan error // nil: they all go through
}

func (f *fetchGate) Run(ctx context.Context, dir string, args ...string) ([]byte, error) {
	if len(args) > 1 && args[0] == "fetch" && args[1] == "--prune" {
		f.began <- struct{}{}
		if f.tokens != nil {
			select {
			case err := <-f.tokens:
				if err != nil {
					return nil, err
				}
			case <-ctx.Done():
				return nil, ctx.Err()
			}
		}
	}
	return f.next.Run(ctx, dir, args...)
}

// fetchWorld is a project whose fetch loop runs on a clock and a timer of the test's, after
// its first round.
type fetchWorld struct {
	f    fixture
	h    *harness
	id   string
	gate *fetchGate
	tick *handTimer

	mu  sync.Mutex
	now time.Time
}

func (w *fetchWorld) Now() time.Time {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.now
}

func (w *fetchWorld) advance(d time.Duration) {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.now = w.now.Add(d)
}

func newFetchWorld(t *testing.T, gated bool) *fetchWorld {
	t.Helper()
	w := &fetchWorld{f: newFixture(t), now: time.Now(), gate: &fetchGate{next: ExecRunner{}, began: make(chan struct{}, 64)},
		tick: &handTimer{c: make(chan time.Time)}}
	if gated {
		w.gate.tokens = make(chan error, 64)
		w.gate.tokens <- nil
	}
	w.h = startHarness(t, "", Options{Runner: w.gate, Now: w.Now, WorktreeRoot: filepath.Join(w.f.base, "wt"),
		FetchInterval: 2 * time.Minute, IdleFetchInterval: 15 * time.Minute,
		loopTimers: func(string, time.Duration) tierTimer { return w.tick }})
	p, err := w.h.store.Register(t.Context(), w.f.project)
	if err != nil {
		t.Fatal(err)
	}
	w.id = p.ID
	w.round(t)
	w.fetched(t, 1)
	w.ended(t)
	return w
}

// round lets the loop look at every project.
func (w *fetchWorld) round(t *testing.T) {
	t.Helper()
	select {
	case w.tick.c <- time.Time{}:
	case <-time.After(5 * time.Second):
		t.Fatal("the fetch loop does not come round")
	}
}

// fetched waits for n fetches to begin.
func (w *fetchWorld) fetched(t *testing.T, n int) {
	t.Helper()
	for i := range n {
		select {
		case <-w.gate.began:
		case <-time.After(5 * time.Second):
			t.Fatalf("fetch %d of %d did not begin", i+1, n)
		}
	}
}

// ended waits until no fetch runs.
func (w *fetchWorld) ended(t *testing.T) {
	t.Helper()
	eventually(t, "the end of the fetch", 5*time.Second, func() bool { return !w.h.store.fetches.busy(w.id) })
}

// quiet fails if another fetch begins by the end of two more rounds: the second one starts
// when the loop is done with whatever woke it before.
func (w *fetchWorld) quiet(t *testing.T, when string) {
	t.Helper()
	w.round(t)
	w.round(t)
	w.ended(t)
	if n := len(w.gate.began); n != 0 {
		t.Errorf("%s: %d more fetches", when, n)
	}
}

// A project is fetched once when somebody asks for it, and its checkouts show then, without
// any timer, that their work has landed. The next scheduled fetch is an interval later.
func TestFetchSoon(t *testing.T) {
	w := newFetchWorld(t, false)
	wt, err := w.h.store.CreateWorktree(t.Context(), CreateWorktreeOptions{ProjectID: w.id, Branch: "feat"})
	if err != nil {
		t.Fatal(err)
	}
	writeFile(t, filepath.Join(wt.Path, "a.txt"), "a\n")
	git(t, wt.Path, "add", ".")
	git(t, wt.Path, "commit", "-q", "-m", "a")
	git(t, wt.Path, "push", "-q", "-u", "origin", "feat")
	if err := w.h.store.Refresh(t.Context(), w.id); err != nil {
		t.Fatal(err)
	}
	status := func() Status {
		got, _ := w.h.store.Snapshot().Worktree(w.id, wt.Path)
		return got.Status
	}
	if s := status(); s.BaseAhead != 1 || s.BaseMerged {
		t.Fatalf("before the merge: %+v", s)
	}
	git(t, w.f.other, "pull", "-q")
	git(t, w.f.other, "fetch", "-q")
	git(t, w.f.other, "merge", "-q", "--squash", "origin/feat")
	git(t, w.f.other, "commit", "-q", "-m", "squashed")
	git(t, w.f.other, "push", "-q")

	w.advance(time.Minute)
	w.h.store.FetchSoon(w.id, 0)
	w.fetched(t, 1)
	eventually(t, "the checkout to say that its work has landed", 5*time.Second, func() bool {
		s := status()
		return s.BaseBehind == 1 && s.BaseMerged
	})
	w.advance(14 * time.Minute)
	w.quiet(t, "before the interval is over")
	w.advance(time.Minute)
	w.round(t)
	w.fetched(t, 1)
}

// What is asked for with a gap waits until the last fetch is that long ago, also when it is
// asked for often.
func TestFetchSoonWaitsForTheGap(t *testing.T) {
	w := newFetchWorld(t, false)
	w.advance(20 * time.Second)
	for range 3 {
		w.h.store.FetchSoon(w.id, time.Minute)
	}
	w.quiet(t, "20 s after the last one")
	if d := w.tick.set(); d != 40*time.Second {
		t.Errorf("the loop looks again in %v, want 40s", d)
	}
	w.advance(40 * time.Second)
	w.round(t)
	w.fetched(t, 1)
	w.ended(t)
	w.quiet(t, "after it")
}

// A fetch that runs already may have asked the remote before the merge, so it is followed by
// one more, however many ask.
func TestFetchSoonDuringAFetch(t *testing.T) {
	w := newFetchWorld(t, true)
	w.h.store.FetchSoon(w.id, 0)
	w.fetched(t, 1)
	for range 3 {
		w.h.store.FetchSoon(w.id, 0)
	}
	w.round(t)
	w.round(t) // the loop does not spin on it meanwhile
	if n := len(w.gate.began); n != 0 {
		t.Fatalf("%d fetches at once", n+1)
	}
	w.gate.tokens <- nil
	w.fetched(t, 1)
	w.gate.tokens <- nil
	w.ended(t)
	w.quiet(t, "after the second")
}

// One that fails (no network) waits for the next interval; one that gave way to somebody in
// the repository does not.
func TestFetchSoonThatFails(t *testing.T) {
	for _, tt := range []struct {
		name string
		fail func(*testing.T, *fetchWorld)
		next time.Duration
	}{
		{"offline", func(_ *testing.T, w *fetchWorld) { w.gate.tokens <- errors.New("could not resolve host") }, 15 * time.Minute},
		{"gave way", func(t *testing.T, w *fetchWorld) {
			if err := w.h.store.repos.Do(t.Context(), w.f.project, repolock.RemoteRefs, func(context.Context) error { return nil }); err != nil {
				t.Fatal(err)
			}
		}, askAgain},
	} {
		t.Run(tt.name, func(t *testing.T) {
			w := newFetchWorld(t, true)
			w.h.store.FetchSoon(w.id, 0)
			w.fetched(t, 1)
			tt.fail(t, w)
			w.ended(t)
			w.advance(tt.next - time.Second)
			w.quiet(t, "before its time")
			w.advance(time.Second)
			w.gate.tokens <- nil
			w.round(t)
			w.fetched(t, 1)
		})
	}
}

// With fetching turned off nothing is fetched, and nobody but a registered project is.
func TestFetchSoonDoesNothing(t *testing.T) {
	f := newFixture(t)
	gate := &fetchGate{next: ExecRunner{}, began: make(chan struct{}, 64)}
	h := startHarness(t, "", Options{Runner: gate}) // FetchInterval -1
	p, err := h.store.Register(t.Context(), f.project)
	if err != nil {
		t.Fatal(err)
	}
	h.store.FetchSoon(p.ID, 0)
	if len(h.store.asked.gap) != 0 || len(gate.began) != 0 {
		t.Error("fetched although fetching is off")
	}
	w := newFetchWorld(t, false)
	w.h.store.FetchSoon("nobody", 0)
	if len(w.h.store.asked.gap) != 0 {
		t.Error("remembers a project that is not registered")
	}
}
