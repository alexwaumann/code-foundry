package daemon

import (
	"context"
	"log/slog"
	"sync"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/presence"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

type fakeSeenHooks struct {
	mu   sync.Mutex
	hook func(string)
}

func (f *fakeSeenHooks) AddSeenHook(fn func(string)) func() {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.hook = fn
	return func() {}
}

func (f *fakeSeenHooks) see(id string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.hook(id)
}

// fakeLooks records the looks: a path for Look, "shown" for LookShown.
type fakeLooks struct{ looks chan string }

func (f fakeLooks) Look(path string) { f.looks <- path }
func (f fakeLooks) LookShown()       { f.looks <- "shown" }

func (f fakeLooks) next(t *testing.T) string {
	t.Helper()
	select {
	case l := <-f.looks:
		return l
	case <-time.After(10 * time.Second):
		t.Fatal("no look")
		return ""
	}
}

func (f fakeLooks) none(t *testing.T) {
	t.Helper()
	select {
	case l := <-f.looks:
		t.Fatalf("an unexpected look: %s", l)
	case <-time.After(100 * time.Millisecond):
	}
}

// Seeing a thread looks at its worktree; presence becoming attended looks at what pages
// show. A thread without a worktree, presence staying attended (another window of the app
// becoming key) and presence going away look at nothing.
func TestProjectLookFollowsTheUser(t *testing.T) {
	hooks := &fakeSeenHooks{}
	looks := fakeLooks{looks: make(chan string, 16)}
	snap := &thread.Snapshot{Threads: []thread.Thread{{ID: "t1", WorktreePath: "/w/one"}, {ID: "t2"}}}
	pres := presence.New()
	stop := startProjectLook(context.Background(), slog.New(slog.DiscardHandler), hooks, func() *thread.Snapshot { return snap }, pres, looks)
	defer stop()

	hooks.see("t1")
	if got := looks.next(t); got != "/w/one" {
		t.Fatalf("seeing t1 looked at %q, want its worktree", got)
	}
	hooks.see("t2")
	hooks.see("gone")
	looks.none(t)

	pres.Set(presence.State{Kind: presence.Foreground, Attended: true})
	if got := looks.next(t); got != "shown" {
		t.Fatalf("a window becoming key: %q, want the pages' checkouts", got)
	}
	pres.Set(presence.State{Kind: presence.Foreground, Attended: true})
	pres.Set(presence.State{Kind: presence.Background})
	looks.none(t)
}
