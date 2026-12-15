package project

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/repolock"
	"github.com/alexwaumann/code-foundry/internal/repolock/repolocktest"
)

// turnRunner stops the first git command that starts with one of hold, until goOn is
// closed, and counts them all.
type turnRunner struct {
	ExecRunner
	hold []string
	here chan struct{} // closed when the first one is there
	goOn chan struct{}
	once sync.Once

	mu  sync.Mutex
	ran []string
}

func newTurnRunner(hold ...string) *turnRunner {
	return &turnRunner{hold: hold, here: make(chan struct{}), goOn: make(chan struct{})}
}

func (r *turnRunner) Run(ctx context.Context, dir string, args ...string) ([]byte, error) {
	line := strings.Join(args, " ")
	for _, h := range r.hold {
		if !strings.HasPrefix(line, h) {
			continue
		}
		r.mu.Lock()
		r.ran = append(r.ran, line)
		r.mu.Unlock()
		r.once.Do(func() {
			close(r.here)
			select {
			case <-r.goOn:
			case <-ctx.Done():
			}
		})
	}
	return r.ExecRunner.Run(ctx, dir, args...)
}

func (r *turnRunner) count() int {
	r.mu.Lock()
	defer r.mu.Unlock()
	return len(r.ran)
}

func async(f func() error) <-chan error {
	ch := make(chan error, 1)
	go func() { ch <- f() }()
	return ch
}

// Git does not wait for .git/config: of two commands that write it at once one fails, or
// leaves its branch without an upstream.
func TestConfigWritersTakeTurns(t *testing.T) {
	type op func(g *Git, id string) error
	create := func(branch, base string) op {
		return func(g *Git, id string) error {
			_, err := g.CreateWorktree(context.Background(), CreateWorktreeOptions{ProjectID: id, Branch: branch, BaseRef: base})
			return err
		}
	}
	remove := func(branch string) op {
		return func(g *Git, id string) error {
			_, err := g.DeleteBranch(context.Background(), DeleteBranchOptions{ProjectID: id, Branch: branch, Force: true})
			return err
		}
	}
	tests := []struct {
		name          string
		first, second op
		tracking      []string // the branches that end up with an upstream
	}{
		{"two worktrees of origin's branches", create("one", ""), create("two", ""), []string{"one", "two"}},
		{"two that name the base", create("one", "origin/one"), create("two", "origin/two"), []string{"one", "two"}},
		{"a local branch called origin/two", create("one", ""), create("two", ""), []string{"one", "two"}},
		{"a worktree and a branch deleted", create("one", ""), remove("old"), []string{"one"}},
		{"a branch deleted and a worktree", remove("old"), create("two", ""), []string{"two"}},
		{"two branches deleted", remove("old"), remove("older"), nil},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			f := newFixture(t)
			git(t, f.project, "push", "-q", "origin", "main:one", "main:two")
			git(t, f.project, "fetch", "-q")
			for _, b := range []string{"old", "older"} {
				git(t, f.project, "branch", "-q", "--track", b, "origin/main")
			}
			if strings.Contains(tt.name, "origin/two") {
				git(t, f.project, "branch", "-q", "origin/two", "main")
			}
			r := newTurnRunner("branch -D", "branch --track", "worktree add --track")
			repos, waits := repolocktest.New()
			h := startHarness(t, "", Options{Runner: r, Repos: repos})
			p, err := h.store.Register(context.Background(), f.project)
			if err != nil {
				t.Fatal(err)
			}
			first := async(func() error { return tt.first(h.store, p.ID) })
			repolocktest.Next(t, r.here, "first command that writes the config")
			second := async(func() error { return tt.second(h.store, p.ID) })
			select {
			case w := <-waits:
				if w.Part != repolock.Config {
					t.Errorf("it waits for %s", w.Part)
				}
			case err := <-second:
				t.Fatalf("the second did not wait (err = %v)", err)
			}
			if n := r.count(); n != 1 {
				t.Errorf("%d commands that write the config at once", n)
			}
			close(r.goOn)
			for _, done := range []<-chan error{first, second} {
				if err := repolocktest.Next(t, done, "end of a command"); err != nil {
					t.Error(err)
				}
			}
			for _, b := range tt.tracking {
				if got := git(t, f.project, "rev-parse", "--symbolic-full-name", b+"@{upstream}"); got != "refs/remotes/origin/"+b {
					t.Errorf("upstream of %s = %q", b, got)
				}
			}
		})
	}
}

// git makes the branch after it has checked the path. The branch is made first now, and goes
// when the worktree cannot be had; one that was there before stays.
func TestWorktreeAddFailsAfterItsBranch(t *testing.T) {
	f := newFixture(t)
	git(t, f.project, "push", "-q", "origin", "main:theirs", "main:ours")
	git(t, f.project, "fetch", "-q")
	git(t, f.project, "branch", "-q", "--track", "ours", "origin/ours")
	h := startHarness(t, "", Options{Runner: failAdd{}})
	p, err := h.store.Register(context.Background(), f.project)
	if err != nil {
		t.Fatal(err)
	}
	for _, tt := range []struct {
		branch, base string
		want         string // the branches left
	}{
		{"theirs", "", ""}, {"theirs", "origin/theirs", ""}, {"ours", "", "ours"},
	} {
		_, err := h.store.CreateWorktree(context.Background(), CreateWorktreeOptions{ProjectID: p.ID, Branch: tt.branch, BaseRef: tt.base})
		if !errors.Is(err, ErrFailedPrecondition) {
			t.Errorf("%s: err = %v", tt.branch, err)
		}
		if got := git(t, f.project, "for-each-ref", "--format=%(refname:short)", "refs/heads/"+tt.branch); got != tt.want {
			t.Errorf("%s from %q: branches = %q, want %q", tt.branch, tt.base, got, tt.want)
		}
	}
}

type failAdd struct{ ExecRunner }

func (r failAdd) Run(ctx context.Context, dir string, args ...string) ([]byte, error) {
	if strings.HasPrefix(strings.Join(args, " "), "worktree add") {
		return nil, &GitError{Dir: dir, Args: args, ExitCode: 128, Stderr: "fatal: could not create leading directories"}
	}
	return r.ExecRunner.Run(ctx, dir, args...)
}

// Cancelled while it waits for another command, a worktree leaves nothing. So ends whoever
// waits when the app shuts down: the stores cancel what they run.
func TestCreateWorktreeCancelledWhileWaiting(t *testing.T) {
	for _, tt := range []struct {
		part repolock.Part
		opts CreateWorktreeOptions
	}{
		{repolock.Config, CreateWorktreeOptions{Branch: "theirs"}},
		{repolock.RemoteRefs, CreateWorktreeOptions{Branch: "theirs", Fetch: true}},
		{repolock.RemoteRefs, CreateWorktreeOptions{Branch: "new", Fetch: true, BaseFromOrigin: true}},
	} {
		t.Run(tt.opts.Branch+" waiting for "+string(tt.part), func(t *testing.T) {
			f := newFixture(t)
			git(t, f.project, "push", "-q", "origin", "main:theirs")
			git(t, f.project, "fetch", "-q")
			repos, waits := repolocktest.New()
			root := filepath.Join(f.base, "worktrees")
			h := startHarness(t, "", Options{Repos: repos, WorktreeRoot: root})
			p, err := h.store.Register(context.Background(), f.project)
			if err != nil {
				t.Fatal(err)
			}
			tt.opts.ProjectID = p.ID
			err = repos.Do(context.Background(), f.project, tt.part, func(context.Context) error {
				ctx, cancel := context.WithCancel(context.Background())
				defer cancel()
				done := async(func() error { _, err := h.store.CreateWorktree(ctx, tt.opts); return err })
				repolocktest.Next(t, waits, "wait")
				cancel()
				return repolocktest.Next(t, done, "end while the repository is held")
			})
			if !errors.Is(err, context.Canceled) {
				t.Errorf("err = %v, want Canceled", err)
			}
			if got := git(t, f.project, "branch", "--list", tt.opts.Branch); got != "" {
				t.Errorf("branch left: %s", got)
			}
			if got := git(t, f.project, "worktree", "list"); strings.Contains(got, "\n") {
				t.Errorf("worktree left:\n%s", got)
			}
			if left, _ := filepath.Glob(filepath.Join(root, "*", "*")); len(left) != 0 {
				t.Errorf("directories left: %v", left)
			}
		})
	}
}

// Whether origin has a branch is asked at once, whatever runs in the repository. A branch
// that only origin has would otherwise be made new while a long fetch or pull goes on.
func TestNewWorktreeOfOriginsBranchDuringFetch(t *testing.T) {
	for _, tt := range []struct {
		name string
		opts CreateWorktreeOptions
	}{
		{"the branch", CreateWorktreeOptions{Branch: "theirs", Fetch: true, ProbeOrigin: true, BaseFromOrigin: true}},
		{"its base", CreateWorktreeOptions{Branch: "mine", BaseRef: "theirs", Fetch: true, BaseFromOrigin: true}},
		{"its base, with the remote", CreateWorktreeOptions{Branch: "mine", BaseRef: "origin/theirs", Fetch: true, BaseFromOrigin: true}},
	} {
		t.Run(tt.name, func(t *testing.T) {
			f := newFixture(t)
			git(t, f.other, "switch", "-q", "-c", "theirs")
			writeFile(t, filepath.Join(f.other, "new"), "x\n")
			git(t, f.other, "add", ".")
			git(t, f.other, "commit", "-q", "-m", "theirs")
			git(t, f.other, "push", "-q", "origin", "theirs")
			repos, waits := repolocktest.New()
			h := startHarness(t, "", Options{Repos: repos})
			p, err := h.store.Register(context.Background(), f.project)
			if err != nil {
				t.Fatal(err)
			}
			tt.opts.ProjectID = p.ID
			err = repos.Do(context.Background(), f.project, repolock.RemoteRefs, func(context.Context) error {
				done := async(func() error { _, err := h.store.CreateWorktree(context.Background(), tt.opts); return err })
				select {
				case w := <-waits:
					t.Errorf("it waits for %s", w.Part)
					return nil
				case err := <-done:
					return err
				}
			})
			if err != nil {
				t.Fatal(err)
			}
			if t.Failed() {
				return
			}
			if got, want := git(t, f.project, "rev-parse", tt.opts.Branch), git(t, f.other, "rev-parse", "theirs"); got != want {
				t.Errorf("%s is at %s, want origin's %s", tt.opts.Branch, got, want)
			}
		})
	}
}

// Threads started together ask the remote for the same base: once for the first, and once
// for all that came while it was asking.
func TestFetchBranchAsksOnce(t *testing.T) {
	f := newFixture(t)
	r := newTurnRunner("fetch --quiet --no-tags")
	repos, waits := repolocktest.New()
	h := startHarness(t, "", Options{Runner: r, Repos: repos})
	fetch := func() error { return h.store.FetchBranch(context.Background(), f.project, "origin", "main") }

	writeFile(t, filepath.Join(f.other, "new"), "x\n")
	git(t, f.other, "add", ".")
	git(t, f.other, "commit", "-q", "-m", "new")
	first := async(fetch)
	repolocktest.Next(t, r.here, "first fetch")
	git(t, f.other, "push", "-q")
	jobs := []<-chan error{first}
	for range 3 {
		jobs = append(jobs, async(fetch))
		repolocktest.Next(t, waits, "wait")
	}
	close(r.goOn)
	for _, done := range jobs {
		if err := repolocktest.Next(t, done, "end of a fetch"); err != nil {
			t.Error(err)
		}
	}
	if n := r.count(); n != 2 {
		t.Errorf("%d fetches, want 2", n)
	}
	if got, want := git(t, f.project, "rev-parse", "origin/main"), git(t, f.other, "rev-parse", "HEAD"); got != want {
		t.Errorf("origin/main = %s, want %s", got, want)
	}
	if err := fetch(); err != nil || r.count() != 3 {
		t.Errorf("asked again later: %d fetches, err = %v; want a third", r.count(), err)
	}
	// A pull in this checkout may be about to merge what it wrote there.
	if _, err := os.Stat(filepath.Join(f.project, ".git", "FETCH_HEAD")); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("it wrote FETCH_HEAD: %v", err)
	}
}

// A project whose fetch waits for its repository leaves its place to another project's.
func TestWaitingFetchKeepsNoPlace(t *testing.T) {
	waiting, other := newFixture(t), newFixture(t)
	for _, f := range []fixture{waiting, other} {
		writeFile(t, filepath.Join(f.other, "new"), "x\n")
		git(t, f.other, "add", ".")
		git(t, f.other, "commit", "-q", "-m", "new")
		git(t, f.other, "push", "-q")
	}
	fetched := make(chan string, 2)
	repos, waits := repolocktest.New()
	h := startHarness(t, "", Options{Repos: repos})
	ids := map[string]string{}
	for _, f := range []fixture{waiting, other} {
		ids[f.project] = fetchable(t, h, f).ID
	}
	h.store.fetches.init()
	h.store.fetches.sem = make(chan struct{}, 1)
	go func() {
		seen := map[string]bool{}
		for ev := range h.sub.C() {
			if u, ok := ev.(WorktreeUpdated); ok && u.Worktree.Status.Behind == 1 && !seen[u.Worktree.Path] {
				seen[u.Worktree.Path] = true
				fetched <- u.Worktree.Path
			}
		}
	}()
	err := repos.Do(context.Background(), waiting.project, repolock.RemoteRefs, func(context.Context) error {
		h.store.fetchAsync(context.Background(), ids[waiting.project])
		repolocktest.Next(t, waits, "wait") // in the only place, until it gave it back
		h.store.fetchAsync(context.Background(), ids[other.project])
		if got := repolocktest.Next(t, fetched, "fetch while the first waits"); got != other.project {
			return fmt.Errorf("%s was fetched first, want %s", got, other.project)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if got := repolocktest.Next(t, fetched, "fetch of the one that waited"); got != waiting.project {
		t.Errorf("%s was fetched second, want %s", got, waiting.project)
	}
}

// Closing the store ends the wait of a project's fetch.
func TestWaitingFetchEndsOnClose(t *testing.T) {
	f := newFixture(t)
	repos, waits := repolocktest.New()
	h := startHarness(t, "", Options{Repos: repos, FetchInterval: 10 * time.Millisecond})
	_ = repos.Do(context.Background(), f.project, repolock.RemoteRefs, func(context.Context) error {
		fetchable(t, h, f)
		repolocktest.Next(t, waits, "wait")
		closed := make(chan struct{})
		go func() { h.close(); close(closed) }()
		repolocktest.Next(t, closed, "end of Close, which waits for the fetch")
		return nil
	})
	if _, err := os.Stat(filepath.Join(f.project, ".git", "FETCH_HEAD")); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("it fetched: %v", err)
	}
}

// fetchable registers f's project and lets the store learn that it has an origin.
func fetchable(t *testing.T, h *harness, f fixture) Project {
	t.Helper()
	p, err := h.store.Register(context.Background(), f.project)
	if err != nil {
		t.Fatal(err)
	}
	if err := h.store.Refresh(context.Background(), p.ID); err != nil {
		t.Fatal(err)
	}
	return p
}

// The fetch on the timer hangs when the network went away. A fetch someone waits for ends it
// instead of waiting for it to fail, at whatever it is: here it has the refs locked, and a
// lock file left behind would fail every fetch from then on.
func TestProjectFetchGivesWay(t *testing.T) {
	f := newFixture(t)
	writeFile(t, filepath.Join(f.other, "new"), "x\n")
	git(t, f.other, "add", ".")
	git(t, f.other, "commit", "-q", "-m", "new")
	git(t, f.other, "push", "-q")
	dir := t.TempDir()
	here, never := filepath.Join(dir, "here"), filepath.Join(dir, "never")
	for _, p := range []string{here, never} {
		if err := syscall.Mkfifo(p, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	hook := fmt.Sprintf("#!/bin/sh\nif [ \"$1\" = prepared ] && mkdir %q 2>/dev/null; then : > %q; cat %q; fi\n", filepath.Join(dir, "first"), here, never)
	if err := os.WriteFile(filepath.Join(f.project, ".git", "hooks", "reference-transaction"), []byte(hook), 0o755); err != nil {
		t.Fatal(err)
	}
	locked := async(func() error { _, err := os.ReadFile(here); return err })

	repos, waits := repolocktest.New()
	h := startHarness(t, "", Options{Repos: repos})
	p := fetchable(t, h, f)
	h.store.fetchAsync(context.Background(), p.ID)
	repolocktest.Next(t, locked, "project fetch with the refs locked")
	user := async(func() error { return h.store.FetchBranch(context.Background(), f.project, "origin", "main") })
	repolocktest.Next(t, waits, "wait")
	if err := repolocktest.Next(t, user, "end of the fetch while the other hangs"); err != nil {
		t.Error(err)
	}
	if got, want := git(t, f.project, "rev-parse", "origin/main"), git(t, f.other, "rev-parse", "HEAD"); got != want {
		t.Errorf("origin/main = %s, want %s", got, want)
	}
}

// Deleting a ref that a fetch is about to move fails the fetch.
func TestForgetRemoteRefWaits(t *testing.T) {
	f := newFixture(t)
	git(t, f.project, "update-ref", "refs/remotes/origin/gone", "main")
	repos, waits := repolocktest.New()
	h := startHarness(t, "", Options{Repos: repos})
	m := h.store.project(fetchable(t, h, f).ID).meta.Load()
	var done <-chan error
	_ = repos.Do(context.Background(), f.project, repolock.RemoteRefs, func(context.Context) error {
		done = async(func() error { h.store.forgetRemoteRef(context.Background(), m, "gone"); return nil })
		repolocktest.Next(t, waits, "wait")
		git(t, f.project, "rev-parse", "--verify", "refs/remotes/origin/gone")
		return nil
	})
	_ = repolocktest.Next(t, done, "end once the repository is free")
	if got := git(t, f.project, "for-each-ref", "refs/remotes/origin/gone"); got != "" {
		t.Errorf("left: %s", got)
	}
}

// A fetch whose turn never came says so: it is not origin that failed, nor does origin lack
// the branch.
func TestFetchBranchWithoutATurn(t *testing.T) {
	f := newFixture(t)
	r := newTurnRunner("fetch")
	repos, waits := repolocktest.New()
	h := startHarness(t, "", Options{Runner: r, Repos: repos})
	err := repos.Do(context.Background(), f.project, repolock.RemoteRefs, func(context.Context) error {
		ctx, cancel := context.WithCancel(context.Background())
		defer cancel()
		done := async(func() error { return h.store.FetchBranch(ctx, f.project, "origin", "main") })
		repolocktest.Next(t, waits, "wait")
		cancel()
		return repolocktest.Next(t, done, "end while the repository is held")
	})
	if !errors.Is(err, repolock.ErrNoTurn) || missingRemoteRef(err) {
		t.Errorf("err = %v, want ErrNoTurn", err)
	}
	if n := r.count(); n != 0 {
		t.Errorf("%d fetches", n)
	}
}
