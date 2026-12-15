package gitops

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/repolock"
	"github.com/alexwaumann/code-foundry/internal/repolock/repolocktest"
	"github.com/alexwaumann/code-foundry/internal/store/operation"
)

// pair is a world whose clone a has a linked worktree on feat, behind origin/main by a
// commit that nobody but b and the origin has.
type pair struct {
	*world
	linked string
	waits  <-chan repolocktest.Wait // the operations that have to wait for their repository
}

func newPair(t *testing.T, opts Options) pair {
	t.Helper()
	repos, waits := repolocktest.New()
	opts.Repos = repos
	p := pair{world: newWorld(t, opts), waits: waits}
	p.linked = filepath.Join(filepath.Dir(p.a), "linked")
	git(t, p.a, "worktree", "add", "-q", "--track", "-b", "feat", p.linked, "origin/main")
	commit(t, p.b, "new", "x\n", "from b")
	git(t, p.b, "push", "-q", "origin", "main")
	return p
}

// stallDownload stops the next fetch that has something to download, after it has read its
// refs and before it has downloaded anything, until release.
func stallDownload(t *testing.T) (stalled <-chan struct{}, release func()) {
	t.Helper()
	dir := t.TempDir()
	here, goOn := filepath.Join(dir, "here"), filepath.Join(dir, "go-on")
	for _, p := range []string{here, goOn} {
		if err := syscall.Mkfifo(p, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	hook := filepath.Join(dir, "hook")
	script := fmt.Sprintf("#!/bin/sh\nif mkdir %q 2>/dev/null; then : > %q; cat %q >/dev/null; fi\nexec \"$@\"\n", filepath.Join(dir, "first"), here, goOn)
	if err := os.WriteFile(hook, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	git(t, dir, "config", "--global", "uploadpack.packObjectsHook", hook)
	ch := make(chan struct{})
	go func() {
		_, _ = os.ReadFile(here) // until the hook opened and closed it
		close(ch)
	}()
	release = sync.OnceFunc(func() {
		if err := os.WriteFile(goOn, nil, 0o600); err != nil {
			t.Error(err)
		}
	})
	t.Cleanup(func() {
		select {
		case <-ch:
			release()
		default: // no fetch got that far
		}
	})
	return ch, release
}

// async runs an operation and delivers it once it has finished.
func async(t *testing.T, f func() (operation.Op, error)) <-chan operation.Op {
	ch := make(chan operation.Op, 1)
	go func() {
		op, err := f()
		if err != nil {
			t.Error(err)
		}
		ch <- op
	}()
	return ch
}

// The fetches of a linked pair move the same refs. Whichever comes second would fail the
// first ("incorrect old value provided") if it ran while that one downloads.
func TestLinkedPairTakesTurns(t *testing.T) {
	ctx := context.Background()
	fetch := func(m *Manager, dir string) (operation.Op, error) {
		return m.Fetch(ctx, FetchOptions{WorktreePath: dir})
	}
	fetchMain := func(m *Manager, dir string) (operation.Op, error) {
		return m.Fetch(ctx, FetchOptions{WorktreePath: dir, Remote: "origin", Branch: "main"})
	}
	pull := func(m *Manager, dir string) (operation.Op, error) { return m.Pull(ctx, PullOptions{WorktreePath: dir}) }
	tests := []struct {
		name          string
		first, second func(m *Manager, dir string) (operation.Op, error) // in linked, in a
	}{
		{"a pull, then a fetch", pull, fetch},
		{"a fetch, then a pull", fetch, pull},
		{"a fetch of one branch, then a pull", fetchMain, pull},
		{"a pull, then a fetch of one branch", pull, fetchMain},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			p := newPair(t, Options{})
			stalled, release := stallDownload(t)
			first := async(t, func() (operation.Op, error) { return tt.first(p.m, p.linked) })
			repolocktest.Next(t, stalled, "download")
			second := async(t, func() (operation.Op, error) { return tt.second(p.m, p.a) })
			select {
			case w := <-p.waits:
				if w.Dir != p.a {
					t.Fatalf("%s waits, want %s", w.Dir, p.a)
				}
			case op := <-second:
				t.Errorf("%s finished while the first was downloading", op.Title)
				second = nil
			}
			release()
			wantOK(t, finished(t, first), "")
			if second != nil {
				wantOK(t, finished(t, second), "")
			}
			if got, want := git(t, p.a, "rev-parse", "origin/main"), git(t, p.b, "rev-parse", "main"); got != want {
				t.Errorf("origin/main = %s, want %s", got, want)
			}
		})
	}
}

// A fetch that is downloading holds up the fetches of its own repository and nothing else,
// whichever of the workers it and the ones behind it would have used.
func TestDownloadHoldsUpNothingElse(t *testing.T) {
	ctx := context.Background()
	p := newPair(t, Options{Workers: 2})
	commit(t, p.linked, "f", "1\n", "feat: one")
	git(t, p.linked, "branch", "--unset-upstream")
	third := filepath.Join(filepath.Dir(p.a), "third")
	git(t, p.a, "worktree", "add", "-q", "--no-track", "-b", "third", third)
	stalled, release := stallDownload(t)
	first := async(t, func() (operation.Op, error) { return p.m.Fetch(ctx, FetchOptions{WorktreePath: p.a}) })
	repolocktest.Next(t, stalled, "download")
	behind := async(t, func() (operation.Op, error) { return p.m.Fetch(ctx, FetchOptions{WorktreePath: third}) })
	repolocktest.Next(t, p.waits, "wait") // with the second worker, until it gave it back

	// Another clone of the same origin, and in this repository a push that sets an upstream,
	// a commit, a worktree and a branch.
	op := func(f func() (operation.Op, error)) operation.Op { return finished(t, async(t, f)) }
	wantOK(t, op(func() (operation.Op, error) { return p.m.Fetch(ctx, FetchOptions{WorktreePath: p.b}) }), "")
	wantOK(t, op(func() (operation.Op, error) { return p.m.Push(ctx, PushOptions{WorktreePath: p.linked}) }), "pushed feat to origin (new branch)")
	if got := git(t, p.linked, "rev-parse", "--abbrev-ref", "feat@{upstream}"); got != "origin/feat" {
		t.Errorf("upstream = %q", got)
	}
	commit(t, p.linked, "f", "2\n", "feat: two")
	git(t, p.a, "worktree", "add", "-q", "--no-track", "-b", "gone", filepath.Join(filepath.Dir(p.a), "gone"))
	git(t, p.a, "worktree", "remove", filepath.Join(filepath.Dir(p.a), "gone"))
	git(t, p.a, "branch", "-q", "-D", "gone")

	select {
	case op := <-first:
		t.Fatalf("the fetch did not last: %+v", op)
	case op := <-behind:
		t.Fatalf("the fetch behind it did not wait: %+v", op)
	default:
	}
	release()
	wantOK(t, finished(t, first), "")
	wantOK(t, finished(t, behind), "")
}

// Auto pull has fetched already. It needs no refs of the repository's, so whoever does has
// not to wait for its post-merge hook, nor it for them.
func TestFastForwardWaitsForNobody(t *testing.T) {
	p := newPair(t, Options{})
	git(t, p.linked, "fetch", "-q")
	ran := filepath.Join(t.TempDir(), "ran")
	if err := os.WriteFile(filepath.Join(p.a, ".git", "hooks", "post-merge"), []byte(fmt.Sprintf("#!/bin/sh\n: > %q\n", ran)), 0o755); err != nil {
		t.Fatal(err)
	}
	pull := func() operation.Op {
		return finished(t, async(t, func() (operation.Op, error) {
			return p.m.Pull(context.Background(), PullOptions{WorktreePath: p.linked, Fetched: true, Title: "Auto pull origin/main"})
		}))
	}
	err := p.m.opts.Repos.Do(context.Background(), p.a, repolock.RemoteRefs, func(context.Context) error {
		op := pull()
		wantOK(t, op, "fast-forwarded: 1 file changed, 1 insertion(+)")
		if !strings.HasPrefix(op.Output, "$ git merge --ff-only '@{upstream}'\nUpdating ") {
			t.Errorf("output:\n%s", op.Output)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if got, want := git(t, p.linked, "rev-parse", "HEAD"), git(t, p.b, "rev-parse", "HEAD"); got != want {
		t.Errorf("HEAD = %s, want %s", got, want)
	}
	if _, err := os.Stat(ran); err != nil {
		t.Errorf("the post-merge hook did not run: %v", err)
	}
	wantOK(t, pull(), "already up to date")
	git(t, p.linked, "reset", "-q", "--hard", "HEAD~1")
	commit(t, p.linked, "mine", "x\n", "diverged")
	wantFailed(t, pull(), "fast-forward")
}

// `git pull` brings the submodules along when submodule.recurse says so; `git merge` does not.
func TestFastForwardUpdatesSubmodules(t *testing.T) {
	for _, recurse := range []string{"false", "true"} {
		t.Run(recurse, func(t *testing.T) {
			p := newPair(t, Options{})
			git(t, p.b, "config", "--global", "protocol.file.allow", "always")
			module := filepath.Join(filepath.Dir(p.a), "module.git")
			git(t, p.b, "clone", "-q", "--bare", p.origin, module)
			git(t, p.b, "submodule", "add", "-q", module, "module")
			git(t, p.b, "commit", "-q", "-m", "a module")
			git(t, p.b, "push", "-q")
			git(t, p.a, "pull", "-q")
			git(t, p.a, "submodule", "update", "-q", "--init")
			commit(t, filepath.Join(p.b, "module"), "more", "x\n", "in the module")
			git(t, filepath.Join(p.b, "module"), "push", "-q", "origin", "HEAD:main")
			git(t, p.b, "commit", "-q", "-am", "the module moves")
			git(t, p.b, "push", "-q")
			git(t, p.a, "fetch", "-q")
			git(t, p.a, "config", "submodule.recurse", recurse)

			wantOK(t, mustOp(t)(p.m.Pull(context.Background(), PullOptions{WorktreePath: p.a, Fetched: true})), "fast-forwarded: 1 file changed, 1 insertion(+), 1 deletion(-)")
			moved := git(t, filepath.Join(p.a, "module"), "rev-parse", "HEAD") == git(t, filepath.Join(p.b, "module"), "rev-parse", "HEAD")
			if want := recurse == "true"; moved != want {
				t.Errorf("the submodule moved: %v, want %v", moved, want)
			}
		})
	}
}

// An operation whose turn does not come in time says what it spent its time on.
func TestTimeoutWhileWaiting(t *testing.T) {
	p := newPair(t, Options{Timeouts: map[operation.Kind]time.Duration{operation.KindFetch: 50 * time.Millisecond}})
	_ = p.m.opts.Repos.Do(context.Background(), p.a, repolock.RemoteRefs, func(context.Context) error {
		op := finished(t, async(t, func() (operation.Op, error) {
			return p.m.Fetch(context.Background(), FetchOptions{WorktreePath: p.linked})
		}))
		wantFailed(t, op, "timed out after 50ms waiting for another Git command in this repository")
		if op.Output != "# did not run: git fetch --prune\n" {
			t.Errorf("output:\n%s", op.Output)
		}
		return nil
	})
}

// finished is the operation async delivers.
func finished(t *testing.T, op <-chan operation.Op) operation.Op {
	t.Helper()
	return repolocktest.Next(t, op, "end of an operation")
}

// Closing kills who runs and ends who waits; neither is waited for.
func TestCloseWithWaiters(t *testing.T) {
	ctx := context.Background()
	p := newPair(t, Options{})
	stalled, _ := stallDownload(t)
	runs := async(t, func() (operation.Op, error) { return p.m.Pull(ctx, PullOptions{WorktreePath: p.linked}) })
	repolocktest.Next(t, stalled, "download")
	waits := async(t, func() (operation.Op, error) { return p.m.Fetch(ctx, FetchOptions{WorktreePath: p.a}) })
	repolocktest.Next(t, p.waits, "wait")
	closed := make(chan error, 1)
	go func() { closed <- p.m.Close() }()
	if err := repolocktest.Next(t, closed, "end of Close while the download is stalled"); err != nil {
		t.Fatal(err)
	}
	for _, op := range []<-chan operation.Op{runs, waits} {
		wantFailed(t, finished(t, op), "canceled: daemon is shutting down")
	}
	if err := p.m.opts.Repos.Do(ctx, p.a, repolock.RemoteRefs, func(context.Context) error { return nil }); err != nil {
		t.Errorf("the repository is not free: %v", err)
	}
}

// An operation waits for its checkout. Asked for by whoever holds a repository, it would
// wait in the wrong order.
func TestOperationWhileHoldingRepository(t *testing.T) {
	p := newPair(t, Options{})
	err := p.m.opts.Repos.Do(context.Background(), p.a, repolock.Config, func(ctx context.Context) error {
		_, err := p.m.Fetch(ctx, FetchOptions{WorktreePath: p.a})
		return err
	})
	if !errors.Is(err, repolock.ErrNested) {
		t.Fatalf("err = %v, want ErrNested", err)
	}
	if ops := p.journal.Snapshot().Ops; len(ops) != 0 {
		t.Errorf("ops = %+v", ops)
	}
}

// The upstream is written once the config is free, not while somebody else writes it.
func TestPushWaitsForConfig(t *testing.T) {
	p := newPair(t, Options{})
	git(t, p.linked, "branch", "--unset-upstream")
	var push <-chan operation.Op
	_ = p.m.opts.Repos.Do(context.Background(), p.a, repolock.Config, func(context.Context) error {
		push = async(t, func() (operation.Op, error) {
			return p.m.Push(context.Background(), PushOptions{WorktreePath: p.linked})
		})
		if w := repolocktest.Next(t, p.waits, "wait"); w.Part != repolock.Config {
			t.Errorf("it waits for %s", w.Part)
		}
		git(t, p.origin, "rev-parse", "--verify", "feat") // pushed meanwhile
		return nil
	})
	wantOK(t, finished(t, push), "pushed feat to origin (new branch)")
	if got := git(t, p.linked, "rev-parse", "--abbrev-ref", "feat@{upstream}"); got != "origin/feat" {
		t.Errorf("upstream = %q", got)
	}
}

// What `git push -u` did after its push, now in a command of its own.
func TestPushSetsUpstream(t *testing.T) {
	config := func(args ...string) func(*testing.T, string) {
		return func(t *testing.T, dir string) { git(t, dir, append([]string{"config"}, args...)...) }
	}
	mine := config("remote.origin.push", "refs/heads/*:refs/heads/users/me/*")
	tests := []struct {
		name     string
		prepare  func(t *testing.T, dir string)
		upstream string // branch.feat.remote and .merge
		pushed   string // origin's branch; "" is feat
	}{
		{"as usual", func(*testing.T, string) {}, "origin refs/heads/feat", ""},
		{"a clone of one branch", config("remote.origin.fetch", "+refs/heads/main:refs/remotes/origin/main"), "origin refs/heads/feat", ""},
		{"origin/feat is another branch of origin's", config("remote.origin.fetch", "+refs/heads/users/me/*:refs/remotes/origin/*"), "origin refs/heads/feat", ""},
		{"a local branch origin/feat", func(t *testing.T, dir string) { git(t, dir, "branch", "origin/feat", "main") }, "origin refs/heads/feat", ""},
		{"a tag origin/feat", func(t *testing.T, dir string) { git(t, dir, "tag", "origin/feat", "main") }, "origin refs/heads/feat", ""},
		{"pushed under another name", mine, "origin refs/heads/users/me/feat", "users/me/feat"},
		{"pushed under another name, with an old origin/feat", func(t *testing.T, dir string) {
			mine(t, dir)
			git(t, dir, "update-ref", "refs/remotes/origin/feat", "main")
		}, "origin refs/heads/users/me/feat", "users/me/feat"},
		// Git does not wait for the lock. The push is done: that is what the operation says.
		{"config locked by a git outside the app", func(t *testing.T, dir string) {
			if err := os.WriteFile(filepath.Join(dir, ".git", "config.lock"), nil, 0o644); err != nil {
				t.Fatal(err)
			}
		}, " ", ""},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			p := newPair(t, Options{})
			git(t, p.linked, "branch", "--unset-upstream")
			commit(t, p.linked, "f", "1\n", "feat: one")
			tt.prepare(t, p.a)
			op := mustOp(t)(p.m.Push(context.Background(), PushOptions{WorktreePath: p.linked}))
			wantOK(t, op, "pushed feat to origin (new branch)")
			get := func(key string) string {
				return git(t, p.linked, "config", "--default", "", "--get", "branch.feat."+key)
			}
			if got := get("remote") + " " + get("merge"); got != tt.upstream {
				t.Errorf("upstream = %q, want %q\n%s", got, tt.upstream, op.Output)
			}
			if locked := strings.Contains(op.Output, "could not lock config file"); locked != (tt.upstream == " ") {
				t.Errorf("output:\n%s", op.Output)
			}
			if got, want := git(t, p.origin, "rev-parse", cmp.Or(tt.pushed, "feat")), git(t, p.linked, "rev-parse", "HEAD"); got != want {
				t.Errorf("origin has %s, want %s", got, want)
			}
		})
	}
}

// branch.autoSetupRebase is for whatever gives a branch an upstream.
func TestPushSetsUpRebase(t *testing.T) {
	for setting, want := range map[string]string{"never": "", "local": "", "remote": "true", "always": "true"} {
		t.Run(setting, func(t *testing.T) {
			p := newPair(t, Options{})
			git(t, p.linked, "branch", "--unset-upstream")
			git(t, p.linked, "config", "branch.autoSetupRebase", setting)
			wantOK(t, mustOp(t)(p.m.Push(context.Background(), PushOptions{WorktreePath: p.linked})), "")
			if got := git(t, p.linked, "config", "--default", "", "--get", "branch.feat.rebase"); got != want {
				t.Errorf("branch.feat.rebase = %q, want %q", got, want)
			}
		})
	}
}

// `git pull --rebase` refuses at once while a rebase is in progress, and that rebase is the
// user's: whatever they resolved in it stays.
func TestPullKeepsTheUsersRebase(t *testing.T) {
	const resolved = "both\n"
	for _, tt := range []struct {
		name string
		when string // the rebase starts
	}{{"under way", "before"}, {"started while the pull waits", "waiting"}} {
		t.Run(tt.name, func(t *testing.T) {
			p := newPair(t, Options{})
			commit(t, p.linked, "new", "mine\n", "conflicts with b's")
			rebase := func() {
				git(t, p.linked, "fetch", "-q")
				if out, err := exec.Command("git", "-C", p.linked, "rebase", "origin/main").CombinedOutput(); err == nil {
					t.Fatalf("no conflict:\n%s", out)
				}
				if err := os.WriteFile(filepath.Join(p.linked, "new"), []byte(resolved), 0o644); err != nil {
					t.Fatal(err)
				}
				git(t, p.linked, "add", "new")
			}
			pull := func() <-chan operation.Op {
				return async(t, func() (operation.Op, error) {
					return p.m.Pull(context.Background(), PullOptions{WorktreePath: p.linked, Rebase: true})
				})
			}
			var op <-chan operation.Op
			if tt.when == "before" {
				rebase()
				op = pull()
			} else {
				_ = p.m.opts.Repos.Do(context.Background(), p.a, repolock.RemoteRefs, func(context.Context) error {
					op = pull()
					repolocktest.Next(t, p.waits, "wait")
					rebase()
					return nil
				})
			}
			wantFailed(t, finished(t, op), "a rebase is in progress")
			if got, err := os.ReadFile(filepath.Join(p.linked, "new")); err != nil || string(got) != resolved {
				t.Errorf("the file is %q (%v), want it as resolved", got, err)
			}
			git(t, p.linked, "-c", "core.editor=true", "rebase", "--continue")
			if got, want := git(t, p.linked, "rev-parse", "HEAD~1"), git(t, p.b, "rev-parse", "main"); got != want {
				t.Errorf("rebased onto %s, want %s", got, want)
			}
		})
	}
}
