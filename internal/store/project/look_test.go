package project

import (
	"context"
	"log/slog"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
)

// An edit whose event never comes (the test's source sends none) shows once the user looks:
// a look at the worktree (its thread opened, a window becoming key), its Changes asked for
// (WorktreeDetail), a page opened on it (FollowCheckout). Looks within LookFresh of a refresh,
// or of each other, cost no second status.
func TestALookShowsAnEditNoEventTold(t *testing.T) {
	f := newFixture(t)
	cr := &countingRunner{next: ExecRunner{}, n: map[string]int{}}
	var ahead atomic.Int64
	now := func() time.Time { return time.Now().Add(time.Duration(ahead.Load())) }
	h := startHarness(t, "", Options{Runner: cr, Now: now})
	r, err := h.store.Register(context.Background(), f.project)
	if err != nil {
		t.Fatal(err)
	}
	h.waitFor("the first status", worktreeUpdated(f.project, func(w Worktree) bool { return !w.Status.RefreshedAt.IsZero() }))
	looked := bus.Subscribe[Looked](h.bus, 16)
	defer looked.Close()

	file := filepath.Join(f.project, "sub", "x.txt")
	modified := func(n int) func(Event) bool {
		return worktreeUpdated(f.project, func(w Worktree) bool { return w.Status.Modified == n })
	}
	// edit writes file and lets the clock pass LookFresh, as a user away from the app would.
	edit := func(content string) int {
		writeFile(t, file, content)
		ahead.Add(int64(LookFresh + time.Second))
		return cr.count("status")
	}
	statuses := func(since int, want int) {
		t.Helper()
		if n := cr.count("status") - since; n != want {
			t.Fatalf("status ran %d times, want %d", n, want)
		}
	}

	before := edit("edited\n")
	h.store.Look(f.project)
	h.store.Look(f.project) // the thread opened as the window became key: one look
	h.store.LookShown()
	h.waitFor("the edit after a look", modified(1))
	statuses(before, 1)
	select {
	case e := <-looked.C():
		if e.Path != f.project || e.ProjectID != r.ID {
			t.Fatalf("Looked %+v", e)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("no Looked for the file finder")
	}
	h.store.Look(f.project) // fresh: refreshed just now
	statuses(before, 1)

	before = edit("x\n") // as the fixture wrote it
	if _, err := h.store.WorktreeDetail(context.Background(), r.ID, f.project); err != nil {
		t.Fatal(err)
	}
	h.waitFor("the revert after Changes was opened", modified(0))
	statuses(before, 1)

	before = edit("edited again\n")
	release := h.store.FollowCheckout(r.ID, f.project)
	defer release()
	h.waitFor("the edit after a page opened on it", modified(1))
	statuses(before, 1)

	// A window becoming key looks at what pages follow and what Changes showed.
	before = edit("x\n")
	h.store.LookShown()
	h.waitFor("the revert after a window became key", modified(0))
	statuses(before, 1)
}

// An open Changes asks for the detail again on each WorktreeDetailUpdated, and asking looks:
// the chain must end when nothing changed, or Changes would be a poll. The GUI asks at once,
// within LookFresh of the refresh that changed the detail, so the look is spared: one status.
// Even asked for LookFresh later each time (a detail slower to compute than LookFresh), the
// second refresh finds the detail as it was and sends nothing, and the chain ends there.
func TestChangesOpenIsNoPoll(t *testing.T) {
	for _, tt := range []struct {
		name  string
		later bool // the GUI asks LookFresh after each event
		want  int
	}{{"asked at once", false, 1}, {"asked LookFresh later", true, 2}} {
		t.Run(tt.name, func(t *testing.T) {
			f := newFixture(t)
			cr := &countingRunner{next: ExecRunner{}, n: map[string]int{}}
			var ahead atomic.Int64
			h := startHarness(t, "", Options{Runner: cr, Now: func() time.Time { return time.Now().Add(time.Duration(ahead.Load())) }})
			r, err := h.store.Register(context.Background(), f.project)
			if err != nil {
				t.Fatal(err)
			}
			h.waitFor("the first status", worktreeUpdated(f.project, func(w Worktree) bool { return !w.Status.RefreshedAt.IsZero() }))
			if _, err := h.store.WorktreeDetail(context.Background(), r.ID, f.project); err != nil {
				t.Fatal(err)
			}
			// Changes opened shows the first detail. Its event answers nothing below: read in the
			// loop, the window's ask for it would be one more look, after the edit's status read.
			h.waitFor("the first detail", func(ev Event) bool {
				u, ok := ev.(WorktreeDetailUpdated)
				return ok && u.Path == f.project
			})
			writeFile(t, filepath.Join(f.project, "sub", "x.txt"), "edited\n")
			ahead.Add(int64(LookFresh + time.Second))
			before := cr.count("status")
			if _, err := h.store.WorktreeDetail(context.Background(), r.ID, f.project); err != nil {
				t.Fatal(err)
			}
			// The window's Changes: each detail event, it asks again.
			quiet := time.NewTimer(2 * time.Second)
			for done := false; !done; {
				select {
				case ev := <-h.sub.C():
					if u, ok := ev.(WorktreeDetailUpdated); ok && u.Path == f.project {
						if tt.later {
							ahead.Add(int64(LookFresh + time.Second))
						}
						if _, err := h.store.WorktreeDetail(context.Background(), r.ID, f.project); err != nil {
							t.Fatal(err)
						}
						quiet.Reset(2 * time.Second)
					}
				case <-quiet.C:
					done = true
				}
			}
			if n := cr.count("status") - before; n != tt.want {
				t.Fatalf("status ran %d times, want %d", n, tt.want)
			}
		})
	}
}

// blockingRunner holds each git status until release is closed, after telling started.
type blockingRunner struct {
	next    Runner
	started chan struct{}
	release chan struct{}
	block   atomic.Bool
}

func (b *blockingRunner) Run(ctx context.Context, dir string, args ...string) ([]byte, error) {
	if args[0] == "status" && b.block.Load() {
		b.started <- struct{}{}
		<-b.release
	}
	return b.next.Run(ctx, dir, args...)
}

// On a big repository a status takes seconds: a look while one runs joins it, and does not
// queue another after it.
func TestALookJoinsARunningStatus(t *testing.T) {
	f := newFixture(t)
	br := &blockingRunner{next: ExecRunner{}, started: make(chan struct{}, 4), release: make(chan struct{})}
	cr := &countingRunner{next: br, n: map[string]int{}}
	var ahead atomic.Int64
	h := startHarness(t, "", Options{Runner: cr, Now: func() time.Time { return time.Now().Add(time.Duration(ahead.Load())) }})
	if _, err := h.store.Register(context.Background(), f.project); err != nil {
		t.Fatal(err)
	}
	h.waitFor("the first status", worktreeUpdated(f.project, func(w Worktree) bool { return !w.Status.RefreshedAt.IsZero() }))
	writeFile(t, filepath.Join(f.project, "sub", "x.txt"), "edited\n")
	br.block.Store(true)
	ahead.Add(int64(LookFresh + time.Second))
	before := cr.count("status")
	h.store.Look(f.project)
	select {
	case <-br.started:
	case <-time.After(10 * time.Second):
		t.Fatal("the look ran no status")
	}
	ahead.Add(int64(LookFresh + time.Second)) // past the first look's own LookFresh
	h.store.Look(f.project)
	k, _ := h.store.statusKey(f.project)
	s := h.store.sched
	s.mu.Lock()
	rerun := s.jobs[k] != nil && s.jobs[k].rerun
	s.mu.Unlock()
	br.block.Store(false)
	close(br.release)
	if rerun {
		t.Fatal("a look while the status ran queued another")
	}
	h.waitFor("the edit", worktreeUpdated(f.project, func(w Worktree) bool { return w.Status.Modified == 1 }))
	if n := cr.count("status") - before; n != 1 {
		t.Fatalf("status ran %d times, want 1", n)
	}
}

// afterRead holds a status job of one worktree at its end, when armed: after the job has read
// the checkout and published, before the scheduler counts it as ended. It is a log handler
// because the job's last act is to log that it is done.
type afterRead struct {
	path    string
	armed   atomic.Bool
	held    chan struct{}
	release chan struct{}
}

func (a *afterRead) Enabled(context.Context, slog.Level) bool { return true }
func (a *afterRead) WithAttrs([]slog.Attr) slog.Handler       { return a }
func (a *afterRead) WithGroup(string) slog.Handler            { return a }
func (a *afterRead) Handle(_ context.Context, r slog.Record) error {
	if r.Message != "job done" {
		return nil
	}
	attrs := map[string]string{}
	r.Attrs(func(at slog.Attr) bool { attrs[at.Key] = at.Value.String(); return true })
	if attrs["job"] == "status" && attrs["worktree"] == a.path && a.armed.CompareAndSwap(true, false) {
		a.held <- struct{}{}
		<-a.release
	}
	return nil
}

// A status that has read the checkout cannot show an edit made after: a look then, while the
// job still ends, asks for another, or the edit stays unseen until a later look or the poll.
func TestALookAfterTheReadAsksAgain(t *testing.T) {
	f := newFixture(t)
	hold := &afterRead{path: f.project, held: make(chan struct{}), release: make(chan struct{})}
	cr := &countingRunner{next: ExecRunner{}, n: map[string]int{}}
	var ahead atomic.Int64
	h := startHarness(t, "", Options{Runner: cr, Log: slog.New(hold), Now: func() time.Time { return time.Now().Add(time.Duration(ahead.Load())) }})
	if _, err := h.store.Register(context.Background(), f.project); err != nil {
		t.Fatal(err)
	}
	h.waitFor("the first status", worktreeUpdated(f.project, func(w Worktree) bool { return !w.Status.RefreshedAt.IsZero() }))
	before := cr.count("status")
	hold.armed.Store(true)
	ahead.Add(int64(LookFresh + time.Second))
	h.store.Look(f.project)
	select {
	case <-hold.held:
	case <-time.After(10 * time.Second):
		t.Fatal("the look ran no status")
	}
	writeFile(t, filepath.Join(f.project, "sub", "x.txt"), "edited\n")
	ahead.Add(int64(LookFresh + time.Second)) // past the first look's own LookFresh
	h.store.Look(f.project)
	k, _ := h.store.statusKey(f.project)
	s := h.store.sched
	s.mu.Lock()
	rerun := s.jobs[k] != nil && s.jobs[k].rerun
	s.mu.Unlock()
	close(hold.release)
	if !rerun {
		t.Fatal("a look after the status had read the checkout joined it")
	}
	h.waitFor("the edit", worktreeUpdated(f.project, func(w Worktree) bool { return w.Status.Modified == 1 }))
	if n := cr.count("status") - before; n != 2 {
		t.Fatalf("status ran %d times, want 2", n)
	}
}

// A status that the scheduler started but that has not yet read the checkout shows an edit
// made before it reads: a look then joins it, as it joins one reading.
func TestALookBeforeTheReadJoins(t *testing.T) {
	f := newFixture(t)
	cr := &countingRunner{next: ExecRunner{}, n: map[string]int{}}
	var ahead atomic.Int64
	h := startHarness(t, "", Options{Runner: cr, Now: func() time.Time { return time.Now().Add(time.Duration(ahead.Load())) }})
	r, err := h.store.Register(context.Background(), f.project)
	if err != nil {
		t.Fatal(err)
	}
	h.waitFor("the first status", worktreeUpdated(f.project, func(w Worktree) bool { return !w.Status.RefreshedAt.IsZero() }))
	writeFile(t, filepath.Join(f.project, "sub", "x.txt"), "edited\n")
	before := cr.count("status")
	// The status job takes the slot's lock before it reads: holding it keeps the job started
	// and unread.
	slot := h.store.slot(r.ID, f.project)
	slot.mu.Lock()
	ahead.Add(int64(LookFresh + time.Second))
	h.store.Look(f.project)
	k, _ := h.store.statusKey(f.project)
	s := h.store.sched
	started := func() bool {
		s.mu.Lock()
		defer s.mu.Unlock()
		return s.jobs[k] != nil && s.jobs[k].running
	}
	for !started() { // the scheduler tells nothing when it starts a job
		select {
		case <-t.Context().Done():
			t.Fatal("the look started no status")
		case <-time.After(time.Millisecond):
		}
	}
	ahead.Add(int64(LookFresh + time.Second)) // past the first look's own LookFresh
	h.store.Look(f.project)
	s.mu.Lock()
	rerun := s.jobs[k].rerun
	s.mu.Unlock()
	slot.mu.Unlock()
	if rerun {
		t.Fatal("a look before the status read the checkout queued another")
	}
	h.waitFor("the edit", worktreeUpdated(f.project, func(w Worktree) bool { return w.Status.Modified == 1 }))
	if n := cr.count("status") - before; n != 1 {
		t.Fatalf("status ran %d times, want 1", n)
	}
}
