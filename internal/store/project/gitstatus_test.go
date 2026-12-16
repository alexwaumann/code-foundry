package project

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
)

// gitStatusWatch follows one project's GitStatus as a live reader does: read, then again
// on each GitStatusChanged, and at no other time.
type gitStatusWatch struct {
	h   *harness
	id  string
	sub *bus.Subscription[GitStatusChanged]
}

func watchGitStatus(h *harness, id string) *gitStatusWatch {
	sub := bus.Subscribe[GitStatusChanged](h.bus, 1024)
	h.t.Cleanup(sub.Close)
	return &gitStatusWatch{h: h, id: id, sub: sub}
}

func (w *gitStatusWatch) until(what string, pred func(GitStatus) bool) GitStatus {
	w.h.t.Helper()
	deadline := time.After(10 * time.Second)
	for {
		s, ok := w.h.store.GitStatus(w.id)
		if ok && pred(s) {
			return s
		}
		select {
		case <-w.sub.C():
		case <-deadline:
			w.h.t.Fatalf("timed out waiting for %s; last GitStatus = %+v, %v", what, s, ok)
		}
	}
}

func current(s GitStatus) bool {
	for _, c := range s.Checkouts {
		if c.State != GitCurrent {
			return false
		}
	}
	return s.State == GitCurrent
}

func mustGitStatus(t *testing.T, h *harness, id string) GitStatus {
	t.Helper()
	s, ok := h.store.GitStatus(id)
	if !ok {
		t.Fatalf("no GitStatus for %s", id)
	}
	return s
}

func TestGitStatusStates(t *testing.T) {
	read := time.Date(2026, 12, 15, 10, 0, 0, 0, time.UTC)
	counts := Status{Upstream: "origin/a", Ahead: 1, Behind: 2, Staged: 3, Modified: 4, Untracked: 5, Conflicted: 6,
		BaseRef: "origin/main", BaseAhead: 7, BaseBehind: 8, BaseMerged: true,
		Operation: OpRebase, OperationStep: 9, OperationTotal: 10, OperationBranch: "b", RefreshedAt: read.Add(time.Hour)}
	failed := counts
	failed.Error = "boom"
	row := func(c Checkout) Checkout {
		c.Path, c.Branch, c.Head = "/p", "a", "sha"
		c.Cleanup.Reason = "rebase in progress"
		switch {
		case c.Error != "":
			c.Cleanup.Reason = "git status failed: boom"
		case c.State == GitLoading:
			c.Cleanup.Reason = "git status not read yet"
		}
		return c
	}
	full := Checkout{Upstream: "origin/a", Ahead: 1, Behind: 2, Staged: 3, Modified: 4, Untracked: 5, Conflicted: 6,
		BaseRef: "origin/main", BaseAhead: 7, BaseBehind: 8, Landed: true, Managed: true,
		Operation: OpRebase, OperationStep: 9, OperationTotal: 10, OperationBranch: "b"}
	in := func(state GitState) Checkout {
		c := full
		if c.State = state; state != GitCurrent {
			c.ReadAt = read
		}
		if state == GitStale {
			c.Error = "boom"
		}
		return row(c)
	}
	wt := func(src statusSource, s Status) []Worktree {
		return []Worktree{{Path: "/p", Branch: "a", Head: "sha", Managed: true, counts: src, countsAt: read, Status: s}}
	}
	tests := []struct {
		name string
		p    Project
		want GitState
		row  *Checkout
	}{
		{"nothing read yet", Project{Git: true}, GitLoading, nil},
		{"a folder missing at startup, before its reconcile", Project{}, GitLoading, nil},
		{"a plain folder", Project{Worktrees: wt(statusUnread, Status{})}, GitNone, nil},
		{"a failed reconcile", Project{Git: true, Error: "boom", Worktrees: wt(statusLive, counts)}, GitUnavailable, nil},
		{"the last run's list", Project{Git: true, Cached: true, Worktrees: wt(statusCached, counts)}, GitCached, new(in(GitCached))},
		{"a live list with the last run's counts", Project{Git: true, Worktrees: wt(statusCached, counts)}, GitCurrent, new(in(GitCached))},
		{"current", Project{Git: true, Worktrees: wt(statusLive, counts)}, GitCurrent, new(in(GitCurrent))},
		{"a failed status over a live one", Project{Git: true, Worktrees: wt(statusLive, failed)}, GitCurrent, new(in(GitStale))},
		{"a failed status over a cached one", Project{Git: true, Worktrees: wt(statusCached, failed)}, GitCurrent, new(in(GitStale))},
		{"a failed first status", Project{Git: true, Worktrees: wt(statusUnread, failed)}, GitCurrent, new(row(Checkout{State: GitUnavailable, Managed: true, Error: "boom"}))},
		{"no status yet", Project{Git: true, Worktrees: wt(statusUnread, Status{})}, GitCurrent, new(row(Checkout{State: GitLoading, Managed: true}))},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got := gitStatusOf(tt.p, read)
			if got.State != tt.want {
				t.Errorf("State = %q, want %q", got.State, tt.want)
			}
			if got.Error != tt.p.Error {
				t.Errorf("Error = %q, want %q", got.Error, tt.p.Error)
			}
			switch {
			case tt.row == nil && len(got.Checkouts) != 0:
				t.Errorf("Checkouts = %+v, want none", got.Checkouts)
			case tt.row != nil && (len(got.Checkouts) != 1 || got.Checkouts[0] != *tt.row):
				t.Errorf("Checkouts = %+v, want %+v", got.Checkouts, *tt.row)
			}
		})
	}
}

// A plain folder has no rows; git init gives it its first under the same project id, on an
// unborn branch. Without .git again it has none.
func TestGitStatusPlainFolderGainsGit(t *testing.T) {
	dir := newPlainDir(t)
	h := startHarness(t, "", Options{})
	ctx := context.Background()
	r, err := h.store.Register(ctx, dir)
	if err != nil {
		t.Fatal(err)
	}
	w := watchGitStatus(h, r.ID)
	if s := mustGitStatus(t, h, r.ID); s.State != GitNone || len(s.Checkouts) != 0 {
		t.Fatalf("plain folder = %+v", s)
	}

	git(t, dir, "init", "-q", "-b", "main")
	h.fsChanged()
	s := w.until("git init", func(s GitStatus) bool { return current(s) && len(s.Checkouts) == 1 })
	first := s.Checkouts[0]
	if first.Path != dir || !first.Main || !first.Unborn || first.Branch != "main" || first.Head != "" || first.Untracked != 1 {
		t.Fatalf("unborn checkout = %+v", first)
	}

	git(t, dir, "commit", "-q", "--allow-empty", "-m", "one")
	h.fsChanged()
	s = w.until("the first commit", func(s GitStatus) bool { return len(s.Checkouts) == 1 && !s.Checkouts[0].Unborn })
	if c := s.Checkouts[0]; c.Path != dir || c.Head == "" {
		t.Fatalf("after the first commit = %+v", c)
	}

	if err := os.RemoveAll(filepath.Join(dir, ".git")); err != nil {
		t.Fatal(err)
	}
	if err := h.store.Refresh(ctx, r.ID); err != nil {
		t.Fatal(err)
	}
	if s := mustGitStatus(t, h, r.ID); s.State != GitNone || len(s.Checkouts) != 0 {
		t.Fatalf("without .git again = %+v", s)
	}
}

// Two worktrees through a branch switch, a detached HEAD, and one of them removed and added
// again. Reading runs no git.
func TestGitStatusCheckouts(t *testing.T) {
	f := newFixture(t)
	side := filepath.Join(f.base, "side")
	git(t, f.project, "worktree", "add", "-q", "-b", "side", side)
	cr := &countingRunner{next: ExecRunner{}, n: map[string]int{}}
	h := startHarness(t, "", Options{Runner: cr})
	ctx := context.Background()
	r, err := h.store.Register(ctx, f.project)
	if err != nil {
		t.Fatal(err)
	}
	h.settle()
	refresh := func() GitStatus {
		t.Helper()
		if err := h.store.Refresh(ctx, r.ID); err != nil {
			t.Fatal(err)
		}
		return mustGitStatus(t, h, r.ID)
	}
	runs := cr.total()
	first := mustGitStatus(t, h, r.ID)
	for range 100 {
		mustGitStatus(t, h, r.ID)
	}
	if n := cr.total() - runs; n != 0 {
		t.Fatalf("reading GitStatus ran git %d times", n)
	}
	if !current(first) || len(first.Checkouts) != 2 {
		t.Fatalf("two worktrees = %+v", first)
	}
	main, linked := first.Checkouts[0], first.Checkouts[1]
	if !main.Main || linked.Main || main.Path != f.project || linked.Path != side {
		t.Fatalf("rows = %+v", first.Checkouts)
	}
	if main.Upstream != "origin/main" || linked.Upstream != "" || linked.Branch != "side" {
		t.Fatalf("rows = %+v", first.Checkouts)
	}

	git(t, side, "switch", "-q", "-c", "renamed")
	writeFile(t, filepath.Join(side, "new.txt"), "x\n")
	git(t, f.project, "commit", "-q", "--allow-empty", "-m", "ahead")
	s := refresh()
	if c := s.Checkouts[1]; c.Path != side || c.Branch != "renamed" || c.Untracked != 1 {
		t.Fatalf("after a branch switch = %+v", c)
	}
	if c := s.Checkouts[0]; c.Ahead != 1 || c.Behind != 0 || c.UpstreamGone {
		t.Fatalf("main after a commit = %+v", c)
	}
	if c := s.Checkouts[1]; s.DefaultBranch != "main" || !slices.Equal(s.Remotes, []string{"origin"}) || c.BaseRef != "origin/main" || c.BaseAhead != 0 || !c.Landed || c.Managed {
		t.Fatalf("a side branch without commits = %+v", s)
	}
	if c := s.Checkouts[0]; c.BaseAhead != 1 || c.Landed {
		t.Fatalf("main against its base = %+v", c)
	}
	git(t, side, "switch", "-q", "--detach")
	if c := refresh().Checkouts[1]; c.Path != side || !c.Detached || c.Unborn || c.Branch != "" || c.Head == "" {
		t.Fatalf("detached = %+v", c)
	}

	git(t, f.project, "worktree", "remove", "--force", side)
	if s := refresh(); len(s.Checkouts) != 1 || s.Checkouts[0].Path != f.project {
		t.Fatalf("after the removal = %+v", s)
	}
	git(t, f.project, "worktree", "add", "-q", side, "side")
	s = refresh()
	if len(s.Checkouts) != 2 || s.Checkouts[1].Path != side || s.Checkouts[1].Branch != "side" || s.Checkouts[1].Untracked != 0 {
		t.Fatalf("after adding it again = %+v", s)
	}

	if err := h.store.Unregister(ctx, r.ID); err != nil {
		t.Fatal(err)
	}
	if s, ok := h.store.GitStatus(r.ID); ok {
		t.Fatalf("unregistered project = %+v", s)
	}
}

// gateRunner holds every git command until open is closed.
type gateRunner struct {
	ExecRunner
	open chan struct{}
}

func (r gateRunner) Run(ctx context.Context, dir string, args ...string) ([]byte, error) {
	select {
	case <-r.open:
		return r.ExecRunner.Run(ctx, dir, args...)
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

// A restart starts from the cache, and a watch sees it turn current, though nothing but
// where the values came from changed and no WorktreeUpdated says so.
func TestGitStatusRestart(t *testing.T) {
	f := newFixture(t)
	side := filepath.Join(f.base, "side")
	git(t, f.project, "worktree", "add", "-q", "-b", "side", side)
	writeFile(t, filepath.Join(side, "new.txt"), "x\n")
	dbPath := filepath.Join(t.TempDir(), "db.sqlite")
	h := startHarness(t, dbPath, Options{})
	r, err := h.store.Register(context.Background(), f.project)
	if err != nil {
		t.Fatal(err)
	}
	h.settle()
	before := mustGitStatus(t, h, r.ID)
	h.close()

	gate := gateRunner{open: make(chan struct{})}
	h = startHarness(t, dbPath, Options{Runner: gate})
	w := watchGitStatus(h, r.ID)
	cached := mustGitStatus(t, h, r.ID)
	if cached.State != GitCached || len(cached.Checkouts) != 2 {
		t.Fatalf("from the cache = %+v", cached)
	}
	for i, c := range cached.Checkouts {
		old := before.Checkouts[i]
		old.State = GitCached
		if c.ReadAt.IsZero() || c.ReadAt.After(time.Now()) || time.Since(c.ReadAt) > time.Hour {
			t.Errorf("read at %v", c.ReadAt)
		}
		if old.ReadAt = c.ReadAt; c != old {
			t.Errorf("cached row = %+v, want %+v", c, old)
		}
	}
	close(gate.open)
	live := w.until("the live state", current)
	for i, c := range live.Checkouts {
		want := cached.Checkouts[i]
		want.State, want.ReadAt = GitCurrent, time.Time{}
		if c != want {
			t.Errorf("live row = %+v, want %+v", c, want)
		}
	}
}

// failingRunner fails `git worktree list` (so every reconcile) or `git status` on demand.
type failingRunner struct {
	ExecRunner
	list, status atomic.Bool
}

func (r *failingRunner) Run(ctx context.Context, dir string, args ...string) ([]byte, error) {
	if (args[0] == "worktree" && args[1] == "list" && r.list.Load()) || (args[0] == "status" && r.status.Load()) {
		return nil, errors.New("boom")
	}
	return r.ExecRunner.Run(ctx, dir, args...)
}

// A failed reconcile leaves nothing to show, and neither does a missing folder. A failed
// status keeps the last values as stale.
func TestGitStatusFailures(t *testing.T) {
	f := newFixture(t)
	fr := &failingRunner{}
	h := startHarness(t, "", Options{Runner: fr})
	ctx := context.Background()
	r, err := h.store.Register(ctx, f.project)
	if err != nil {
		t.Fatal(err)
	}
	refresh := func() GitStatus {
		t.Helper()
		if err := h.store.Refresh(ctx, r.ID); err != nil {
			t.Fatal(err)
		}
		return mustGitStatus(t, h, r.ID)
	}
	writeFile(t, filepath.Join(f.project, "new.txt"), "x\n")
	want := refresh().Checkouts[0]

	fr.status.Store(true)
	before := time.Now()
	s := refresh()
	stale := want
	stale.State, stale.Error, stale.ReadAt = GitStale, "boom", s.Checkouts[0].ReadAt
	if s.State != GitCurrent || s.Checkouts[0] != stale || stale.ReadAt.IsZero() || !stale.ReadAt.Before(before) {
		t.Fatalf("a failed status = %+v, want %+v read before %v", s, stale, before)
	}
	if s := refresh(); s.Checkouts[0] != stale {
		t.Fatalf("failed again = %+v, want %+v", s, stale)
	}
	fr.status.Store(false)
	if s := refresh(); s.Checkouts[0] != want {
		t.Fatalf("after it = %+v, want %+v", s, want)
	}

	fr.list.Store(true)
	if s := refresh(); s.State != GitUnavailable || len(s.Checkouts) != 0 || s.Error != "boom" {
		t.Fatalf("a failed reconcile = %+v", s)
	}
	fr.list.Store(false)
	if s := refresh(); !current(s) || len(s.Checkouts) != 1 || s.Checkouts[0] != want {
		t.Fatalf("after it = %+v, want %+v", s, want)
	}

	away := f.project + "-away"
	if err := os.Rename(f.project, away); err != nil {
		t.Fatal(err)
	}
	if s := refresh(); s.State != GitUnavailable || len(s.Checkouts) != 0 || !strings.Contains(s.Error, "no such file") {
		t.Fatalf("without its folder = %+v", s)
	}
	if err := os.Rename(away, f.project); err != nil {
		t.Fatal(err)
	}
	if s := refresh(); !current(s) || len(s.Checkouts) != 1 || s.Checkouts[0] != want {
		t.Fatalf("with its folder back = %+v, want %+v", s, want)
	}
}

// A deleted upstream is told from one that is even with the branch, whether its ref was
// packed or loose, and after a restart. Nothing an Event's reader sees changed, so none is
// published.
func TestGitStatusUpstreamGone(t *testing.T) {
	f := newFixture(t)
	side := filepath.Join(f.base, "side")
	git(t, f.project, "worktree", "add", "-q", "-b", "side", side)
	git(t, side, "push", "-q", "-u", "origin", "side")
	dbPath := filepath.Join(t.TempDir(), "db.sqlite")
	h := startHarness(t, dbPath, Options{})
	r, err := h.store.Register(context.Background(), f.project)
	if err != nil {
		t.Fatal(err)
	}
	h.settle()
	w := watchGitStatus(h, r.ID)
	even := mustGitStatus(t, h, r.ID).Checkouts[1]
	if even.Upstream != "origin/side" || even.UpstreamGone || even.Ahead != 0 || even.Behind != 0 {
		t.Fatalf("even with its upstream = %+v", even)
	}
	gone := even
	gone.UpstreamGone = true
	sideIs := func(want Checkout) func(GitStatus) bool {
		return func(s GitStatus) bool { return len(s.Checkouts) == 2 && s.Checkouts[1] == want }
	}
	for _, packed := range []bool{true, false} {
		if packed {
			git(t, f.project, "pack-refs", "--all", "--prune")
		}
		h.fsChanged()
		h.settle()
		drain(h)
		git(t, f.other, "push", "-q", "origin", "--delete", "side")
		git(t, f.project, "-c", "maintenance.auto=false", "fetch", "-q", "--prune")
		h.fsChanged()
		w.until("the upstream gone", sideIs(gone))
		h.settle()
		if sawWorktreeUpdated(h, side) {
			t.Errorf("packed %v: a WorktreeUpdated for a change it does not carry", packed)
		}
		if packed {
			git(t, side, "push", "-q", "origin", "side")
			h.fsChanged()
			w.until("the upstream back", sideIs(even))
		}
	}
	h.close()

	h = startHarness(t, dbPath, Options{Runner: blockedRunner{}})
	gone.State, gone.ReadAt = GitCached, mustGitStatus(t, h, r.ID).Checkouts[1].ReadAt
	if s := mustGitStatus(t, h, r.ID); !sideIs(gone)(s) {
		t.Fatalf("from the cache = %+v, want %+v", s, gone)
	}
}
