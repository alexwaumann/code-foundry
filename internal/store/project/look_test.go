package project

import (
	"context"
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
