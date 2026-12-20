package project

import (
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
)

// The uncommitted files are those the detail marks, and cost no git command.
func TestUncommittedAreTheFilesTheDetailMarks(t *testing.T) {
	runner := &countingRunner{next: ExecRunner{}, n: map[string]int{}}
	f := newCompareFixtureWith(t, Options{Runner: runner})
	f.h.fsChanged()
	f.h.settle()
	d, err := f.h.store.WorktreeDetail(t.Context(), f.id, f.path)
	if err != nil {
		t.Fatal(err)
	}
	var want []string
	for _, c := range d.Files {
		if c.Uncommitted {
			want = append(want, c.Status+" "+c.Path)
		}
	}
	f.h.settle()
	runner.mu.Lock()
	before := fmt.Sprint(runner.n)
	runner.mu.Unlock()
	files, truncated := f.h.store.Uncommitted(f.id, f.path)
	var got []string
	for _, c := range files {
		got = append(got, c.Status+" "+c.Path)
	}
	if !slices.Equal(got, want) || len(want) == 0 || truncated {
		t.Errorf("got %q (truncated %t), want %q", got, truncated, want)
	}
	runner.mu.Lock()
	defer runner.mu.Unlock()
	if after := fmt.Sprint(runner.n); after != before {
		t.Errorf("it ran git: %s, before %s", after, before)
	}
}

// A ref that moved without an event is seen at the next look, and the list then has it too.
func TestRefsRevision(t *testing.T) {
	clk := &testClock{t: time.Now()}
	f := newFixture(t)
	h := startHarness(t, "", Options{Now: clk.Now})
	p, err := h.store.Register(t.Context(), f.project)
	if err != nil {
		t.Fatal(err)
	}
	h.settle()
	first := h.store.RefsRevision(p.ID)
	clk.advance(refsCacheTTL / 2)
	if _, err := h.store.ListRefs(t.Context(), p.ID); err != nil {
		t.Fatal(err)
	}
	head, err := os.ReadFile(filepath.Join(f.project, ".git", "refs", "heads", "main"))
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(f.project, ".git", "refs", "heads", "quiet"), head, 0o600); err != nil {
		t.Fatal(err)
	}
	clk.advance(refsCacheTTL/2 + time.Second) // the list is still good for a moment
	second := h.store.RefsRevision(p.ID)
	refs, err := h.store.ListRefs(t.Context(), p.ID)
	if err != nil {
		t.Fatal(err)
	}
	if first == "" || second == first || !slices.Contains(refs.Local, "quiet") {
		t.Errorf("revision %q, then %q, with the branches %q", first, second, refs.Local)
	}
	clk.advance(time.Hour)
	if again := h.store.RefsRevision(p.ID); again != second {
		t.Errorf("an hour later without a change: %q, want %q", again, second)
	}
	if got := h.store.RefsRevision("none"); got != "" {
		t.Errorf("of no project: %q", got)
	}
}

// Once a worktree is not new any more its cleanup verdict is another one. Those who show it
// are told, also when the app was started again in between.
func TestCleanupVerdictOfANewWorktreeIsToldWhenItChanges(t *testing.T) {
	clk := &testClock{t: time.Now()}
	f := newFixture(t)
	path := filepath.Join(t.TempDir(), "db")
	root := filepath.Join(f.base, "wt")
	h := startHarness(t, path, Options{Now: clk.Now, WorktreeRoot: root})
	timers := &manualClock{}
	h.store.fresh.setClock(timers.after)
	p, err := h.store.Register(t.Context(), f.project)
	if err != nil {
		t.Fatal(err)
	}
	wt, err := h.store.CreateWorktree(t.Context(), CreateWorktreeOptions{ProjectID: p.ID, Branch: "new"})
	if err != nil {
		t.Fatal(err)
	}
	h.settle()
	cleanup := func(h *harness) CheckoutCleanup {
		t.Helper()
		for _, c := range mustGitStatus(t, h, p.ID).Checkouts {
			if c.Path == wt.Path {
				return c.Cleanup
			}
		}
		t.Fatal("no such checkout")
		return CheckoutCleanup{}
	}
	if c := cleanup(h); c.Removable {
		t.Errorf("just made: %+v", c)
	}
	told := bus.Subscribe[GitStatusChanged](h.bus, 16)
	defer told.Close()
	clk.advance(FreshFor)
	if n := timers.fire(); n != 1 {
		t.Fatalf("%d timers, want 1", n)
	}
	if e := <-told.C(); e != (GitStatusChanged{ProjectID: p.ID, Path: wt.Path}) {
		t.Errorf("told %+v", e)
	}
	if c := cleanup(h); !c.Removable {
		t.Errorf("after %s: %+v", FreshFor, c)
	}
	if err := h.store.Close(); err != nil {
		t.Fatal(err)
	}

	clk.advance(-time.Minute)
	again := startHarness(t, path, Options{Now: clk.Now, WorktreeRoot: root})
	if n := len(again.store.fresh.timers); n != 1 {
		t.Errorf("started again before that: %d timers, want 1", n)
	}
	_ = again.store.Close()
	clk.advance(time.Minute)
	if n := len(startHarness(t, path, Options{Now: clk.Now, WorktreeRoot: root}).store.fresh.timers); n != 0 {
		t.Errorf("started again after it: %d timers, want none", n)
	}
}
