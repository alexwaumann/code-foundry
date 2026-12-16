package gitops

import (
	"cmp"
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/store/operation"
	"github.com/alexwaumann/code-foundry/internal/store/project"
)

type fakeGitHub struct {
	mu       sync.Mutex
	notified []string // "slug|branch"
}

func (f *fakeGitHub) NotifyBranchChanged(_ context.Context, slug, branch string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.notified = append(f.notified, strings.ToLower(slug)+"|"+branch)
}

func (f *fakeGitHub) notifications() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return slices.Clone(f.notified)
}

func TestPushNotifiesGitHub(t *testing.T) {
	ctx := context.Background()

	t.Run("successful Push notifies GitHub bridge", func(t *testing.T) {
		ghBridge := &fakeGitHub{}
		w := newWorld(t, Options{GitHub: ghBridge})
		git(t, w.a, "switch", "-q", "-c", "feat/notify")
		commit(t, w.a, "n.txt", "1\n", "feat: notify")
		op := mustOp(t)(w.m.Push(ctx, PushOptions{WorktreePath: w.a}))
		wantOK(t, op, "pushed feat/notify to origin (new branch)")
		_ = w.m.Close()
		if got := ghBridge.notifications(); !slices.Equal(got, []string{"me/a|feat/notify"}) {
			t.Errorf("notifications = %v, want [me/a|feat/notify]", got)
		}
	})

	t.Run("failed Push does not notify GitHub bridge", func(t *testing.T) {
		ghBridge := &fakeGitHub{}
		w := newWorld(t, Options{GitHub: ghBridge})
		git(t, w.a, "switch", "-q", "--detach")
		wantFailed(t, mustOp(t)(w.m.Push(ctx, PushOptions{WorktreePath: w.a})), "detached")
		_ = w.m.Close()
		if got := ghBridge.notifications(); len(got) != 0 {
			t.Errorf("notifications after failed Push = %v, want none", got)
		}
	})

	// What a job pushed is on GitHub, whether the rest of the job works or not.
	for _, tt := range []struct {
		name string
		push bool
		err  error
		want []string
	}{
		{"a job that pushes and fails", true, errors.New("refused"), []string{"me/a|feat/job"}},
		{"a job that pushes", true, nil, []string{"me/a|feat/job"}},
		{"a job that fails before it pushes", false, errors.New("refused"), nil},
	} {
		t.Run(tt.name, func(t *testing.T) {
			ghBridge := &fakeGitHub{}
			w := newWorld(t, Options{GitHub: ghBridge})
			git(t, w.a, "switch", "-q", "-c", "feat/job")
			commit(t, w.a, "p.txt", "1\n", "feat: job")
			op := mustOp(t)(w.m.Do(ctx, Job{Kind: operation.KindPRCreate, WorktreePath: w.a, Pushes: true, Body: func(ctx context.Context, x *Run) (string, string, error) {
				b, err := x.CurrentBranch(ctx)
				if err == nil && tt.push {
					_, err = x.Push(ctx, b, false)
				}
				return "", "", cmp.Or(err, tt.err)
			}}))
			if op.OK() != (tt.err == nil) {
				t.Errorf("op = %+v", op)
			}
			_ = w.m.Close()
			if got := ghBridge.notifications(); !slices.Equal(got, tt.want) {
				t.Errorf("notifications = %v, want %v", got, tt.want)
			}
		})
	}
}

// The project store is told of what an operation may have changed and where: the checkout,
// as the store has it, whichever of its directories the operation ran in.
func TestWhatTheProjectStoreReads(t *testing.T) {
	w := newWorld(t, Options{})
	sub := filepath.Join(w.a, "some", "dir")
	nested := filepath.Join(w.a, "nested")
	if err := os.MkdirAll(sub, 0o755); err != nil {
		t.Fatal(err)
	}
	git(t, w.a, "clone", "-q", w.origin, nested)
	ctx := t.Context()
	for _, tt := range []struct {
		name string
		run  func() (operation.Op, error)
		want string // what follows "AfterOperation <the checkout>"; "-": nothing is read
	}{
		{"fetch", func() (operation.Op, error) { return w.m.Fetch(ctx, FetchOptions{WorktreePath: w.a}) }, " remote refs"},
		{"pull", func() (operation.Op, error) { return w.m.Pull(ctx, PullOptions{WorktreePath: w.a}) }, " remote refs"},
		{"push", func() (operation.Op, error) { return w.m.Push(ctx, PushOptions{WorktreePath: sub}) }, ""},
		{"in a nested repository", func() (operation.Op, error) { return w.m.Pull(ctx, PullOptions{WorktreePath: nested}) }, " nested remote refs"},
		{"outside every project", func() (operation.Op, error) { return w.m.Fetch(ctx, FetchOptions{WorktreePath: w.b}) }, "-"},
		{"a job that pushes", func() (operation.Op, error) {
			return w.m.Do(ctx, Job{Kind: operation.KindPRCreate, WorktreePath: w.a, Pushes: true, Body: func(context.Context, *Run) (string, string, error) { return "", "", nil }})
		}, ""},
		{"a job that does not", func() (operation.Op, error) {
			return w.m.Do(ctx, Job{Kind: operation.KindPROpen, WorktreePath: w.a, Body: func(context.Context, *Run) (string, string, error) { return "", "", nil }})
		}, "-"},
	} {
		w.projects.Calls = nil
		wantOK(t, mustOp(t)(tt.run()), "")
		var want []string
		if tt.want != "-" {
			want = []string{"AfterOperation " + w.a + tt.want}
		}
		if !slices.Equal(w.projects.Calls, want) {
			t.Errorf("%s: calls %q, want %q", tt.name, w.projects.Calls, want)
		}
	}
}

// A push that moved nothing is no news to GitHub.
func TestPushOfNothingTellsNobody(t *testing.T) {
	ghBridge := &fakeGitHub{}
	w := newWorld(t, Options{GitHub: ghBridge})
	git(t, w.a, "switch", "-q", "-c", "feat/noop")
	commit(t, w.a, "n.txt", "1\n", "feat: noop")
	git(t, w.a, "push", "-q", "origin", "feat/noop")
	// Nothing to push, but a branch of the remote's that this one follows from now on.
	wantOK(t, mustOp(t)(w.m.Push(t.Context(), PushOptions{WorktreePath: w.a})), "already up to date")
	wantOK(t, mustOp(t)(w.m.Push(t.Context(), PushOptions{WorktreePath: w.a})), "already up to date")
	_ = w.m.Close()
	if got := ghBridge.notifications(); !slices.Equal(got, []string{"me/a|feat/noop"}) {
		t.Errorf("notifications = %v, want one", got)
	}
}

// An operation is finished once the project store has read what it changed, or has failed
// to, or has taken as long as an operation waits for it. That is nobody's concern but the
// operation's own: its outcome is what git said.
func TestOperationWaitsForTheProjectStore(t *testing.T) {
	for _, tt := range []struct {
		name  string
		pull  bool          // cannot fast-forward, so it fails
		end   func(*waited) // lets the operation finish
		still bool          // the read goes on afterwards
	}{
		{"read", false, func(s *waited) { s.read <- nil }, false},
		{"read after a failure", true, func(s *waited) { s.read <- nil }, false},
		{"cannot be read", false, func(s *waited) { s.read <- errors.New("no disk") }, false},
		{"hangs", false, func(s *waited) { s.limit <- time.Time{} }, true},
	} {
		t.Run(tt.name, func(t *testing.T) {
			w := newWorld(t, Options{})
			s := &waited{reading: make(chan struct{}), read: make(chan error), limit: make(chan time.Time)}
			ended := make(chan error, 1)
			w.projects.OnAfterOperation = func(ctx context.Context, _ project.Operated) error {
				s.reading <- struct{}{}
				select {
				case err := <-s.read:
					return err
				case <-ctx.Done():
					ended <- ctx.Err()
					return ctx.Err()
				}
			}
			w.m.after = func(d time.Duration) <-chan time.Time {
				if d != SettleTimeout {
					t.Errorf("limit = %v", d)
				}
				return s.limit
			}
			run := func() (operation.Op, error) { return w.m.Fetch(t.Context(), FetchOptions{WorktreePath: w.a}) }
			if tt.pull {
				commit(t, w.b, "README", "b\n", "b")
				git(t, w.b, "push", "-q")
				commit(t, w.a, "other", "a\n", "a")
				run = func() (operation.Op, error) { return w.m.Pull(t.Context(), PullOptions{WorktreePath: w.a}) }
			}
			op := async(t, run)
			<-s.reading
			if got := w.journal.Snapshot().Ops[0]; got.State != operation.StateRunning || !w.m.Busy(w.a) {
				t.Errorf("while its result is read: %+v, busy %v", got, w.m.Busy(w.a))
			}
			tt.end(s)
			if got := <-op; got.OK() == tt.pull || w.m.Busy(w.a) {
				t.Errorf("op = %+v, busy %v", got, w.m.Busy(w.a))
			}
			select {
			case err := <-ended:
				t.Errorf("the read ended with its operation: %v", err)
			default:
			}
			_ = w.m.Close()
			if tt.still && <-ended == nil {
				t.Error("the read outlived the daemon")
			}
		})
	}
}

// waited is the read of what an operation changed, in a test's hand.
type waited struct {
	reading chan struct{} // it has begun
	read    chan error    // how it ends
	limit   chan time.Time
}

// The daemon does not wait for a read that hangs.
func TestCloseDuringTheRead(t *testing.T) {
	w := newWorld(t, Options{})
	reading := make(chan struct{})
	w.projects.OnAfterOperation = func(ctx context.Context, _ project.Operated) error {
		close(reading)
		<-ctx.Done()
		return ctx.Err()
	}
	w.m.after = func(time.Duration) <-chan time.Time { return nil }
	op := async(t, func() (operation.Op, error) { return w.m.Fetch(t.Context(), FetchOptions{WorktreePath: w.a}) })
	<-reading
	_ = w.m.Close()
	if got := <-op; !got.OK() {
		t.Errorf("op = %+v", got)
	}
}

func TestReadHeadBranch(t *testing.T) {
	t.Run("parseHeadFile", func(t *testing.T) {
		tests := []struct {
			name         string
			content      string
			wantBranch   string
			wantAttached bool
			wantOK       bool
		}{
			{"main branch", "ref: refs/heads/main\n", "main", true, true},
			{"slashed branch", "ref: refs/heads/perf/gitops-update-gh-bridge\n", "perf/gitops-update-gh-bridge", true, true},
			{"detached sha1", strings.Repeat("a", 40) + "\n", "", false, true},
			{"detached sha256", strings.Repeat("0123456789abcdef", 4) + "\n", "", false, true},
			{"reftable placeholder falls back", "ref: refs/heads/.invalid\n", "", false, false},
			{"non-branch ref falls back", "ref: refs/tags/v1.0.0\n", "", false, false},
			{"empty falls back", "", "", false, false},
			{"garbage falls back", "not-a-sha", "", false, false},
		}
		for _, tt := range tests {
			t.Run(tt.name, func(t *testing.T) {
				b, att, ok := parseHeadFile(tt.content)
				if b != tt.wantBranch || att != tt.wantAttached || ok != tt.wantOK {
					t.Errorf("parseHeadFile(%q) = (%q, %v, %v), want (%q, %v, %v)",
						tt.content, b, att, ok, tt.wantBranch, tt.wantAttached, tt.wantOK)
				}
			})
		}
	})

	t.Run("linked worktree and subdirectory", func(t *testing.T) {
		w := newWorld(t, Options{})
		wtDir := filepath.Join(filepath.Dir(w.a), "wt-linked")
		git(t, w.a, "worktree", "add", "-q", "-b", "feat/linked", wtDir)
		sub := filepath.Join(wtDir, "nested", "dir")
		if err := os.MkdirAll(sub, 0o755); err != nil {
			t.Fatal(err)
		}
		b, att, ok := readHeadBranch(sub)
		if !ok || !att || b != "feat/linked" {
			t.Fatalf("readHeadBranch(%s) = (%q, %v, %v), want (feat/linked, true, true)", sub, b, att, ok)
		}
	})

	t.Run("relative gitdir pointer", func(t *testing.T) {
		root := t.TempDir()
		gitDir := filepath.Join(root, "actual-gitdir")
		wtDir := filepath.Join(root, "wt")
		if err := os.MkdirAll(gitDir, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.MkdirAll(wtDir, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(gitDir, "HEAD"), []byte("ref: refs/heads/rel-branch\n"), 0o644); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(wtDir, ".git"), []byte("gitdir: ../actual-gitdir\n"), 0o644); err != nil {
			t.Fatal(err)
		}
		b, att, ok := readHeadBranch(wtDir)
		if !ok || !att || b != "rel-branch" {
			t.Fatalf("readHeadBranch(relative) = (%q, %v, %v), want (rel-branch, true, true)", b, att, ok)
		}
	})
}
