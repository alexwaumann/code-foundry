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

func TestPushMinimalProjectRefresh(t *testing.T) {
	ctx := context.Background()
	w := newWorld(t, Options{})
	// Set DefaultBranch so feature-branch pushes can use TouchNow instead of full Refresh.
	w.projects.Put(project.Project{
		ID: "ra", Path: w.a, Name: "a", DefaultBranch: "main", GitHubSlug: "me/a",
		Remotes:   []string{"origin"},
		Worktrees: []project.Worktree{{ProjectID: "ra", Path: w.a, Branch: "main", IsMain: true}},
	})

	// Feature branch push: touches only the single worktree.
	git(t, w.a, "switch", "-q", "-c", "feat/minimal")
	commit(t, w.a, "m.txt", "1\n", "feat: minimal")
	wantOK(t, mustOp(t)(w.m.Push(ctx, PushOptions{WorktreePath: w.a})), "pushed feat/minimal to origin (new branch)")

	// No-op push ("already up to date") with existing upstream: skips both Refresh/TouchNow and GH notify.
	ghBridge := &fakeGitHub{}
	wNoop := newWorld(t, Options{GitHub: ghBridge})
	wNoop.projects.Put(project.Project{
		ID: "ra", Path: wNoop.a, Name: "a", DefaultBranch: "main", GitHubSlug: "me/a",
		Remotes:   []string{"origin"},
		Worktrees: []project.Worktree{{ProjectID: "ra", Path: wNoop.a, Branch: "main", IsMain: true}},
	})
	git(t, wNoop.a, "switch", "-q", "-c", "feat/noop")
	commit(t, wNoop.a, "n.txt", "1\n", "feat: noop")
	wantOK(t, mustOp(t)(wNoop.m.Push(ctx, PushOptions{WorktreePath: wNoop.a})), "pushed feat/noop to origin (new branch)")
	// Push again with upstream already set: true no-op.
	wantOK(t, mustOp(t)(wNoop.m.Push(ctx, PushOptions{WorktreePath: wNoop.a})), "already up to date")
	_ = wNoop.m.Close()
	if !slices.Equal(wNoop.projects.Calls, []string{"TouchNow " + wNoop.a}) {
		t.Errorf("project calls for feature push + no-op push = %v, want [TouchNow %s]", wNoop.projects.Calls, wNoop.a)
	}
	if got := ghBridge.notifications(); !slices.Equal(got, []string{"me/a|feat/noop"}) {
		t.Errorf("GH notifications for push + no-op push = %v, want 1 notification", got)
	}

	// Subdirectory push on a feature branch: TouchNow receives the registered worktree root, not the subdir.
	sub := filepath.Join(w.a, "nested", "dir")
	if err := os.MkdirAll(sub, 0o755); err != nil {
		t.Fatal(err)
	}
	commit(t, w.a, "m2.txt", "2\n", "feat: subdir push")
	wantOK(t, mustOp(t)(w.m.Push(ctx, PushOptions{WorktreePath: sub})), "pushed feat/minimal to origin")
	_ = w.m.Close()
	if !slices.Equal(w.projects.Calls, []string{"TouchNow " + w.a, "TouchNow " + w.a}) {
		t.Errorf("project calls for root + subdir feature pushes = %v, want two [TouchNow %s]", w.projects.Calls, w.a)
	}

	// Push that prints "Everything up-to-date" while setting a new upstream (-u) must still refresh.
	wUp := newWorld(t, Options{})
	wUp.projects.Put(project.Project{
		ID: "ra", Path: wUp.a, Name: "a", DefaultBranch: "main", GitHubSlug: "me/a",
		Remotes:   []string{"origin"},
		Worktrees: []project.Worktree{{ProjectID: "ra", Path: wUp.a, Branch: "main", IsMain: true}},
	})
	git(t, wUp.a, "switch", "-q", "-c", "feat/set-up")
	commit(t, wUp.a, "u.txt", "1\n", "feat: set-up")
	// Push once without setting upstream, then push via gitops (which sets it after the push).
	git(t, wUp.a, "push", "-q", "origin", "feat/set-up")
	wantOK(t, mustOp(t)(wUp.m.Push(ctx, PushOptions{WorktreePath: wUp.a})), "already up to date")
	_ = wUp.m.Close()
	if !slices.Equal(wUp.projects.Calls, []string{"TouchNow " + wUp.a}) {
		t.Errorf("project calls for already-up-to-date -u push = %v, want [TouchNow %s]", wUp.projects.Calls, wUp.a)
	}

	// Default branch push: triggers full project Refresh because origin/main moved.
	w2 := newWorld(t, Options{})
	w2.projects.Put(project.Project{
		ID: "ra", Path: w2.a, Name: "a", DefaultBranch: "main", GitHubSlug: "me/a",
		Remotes:   []string{"origin"},
		Worktrees: []project.Worktree{{ProjectID: "ra", Path: w2.a, Branch: "main", IsMain: true}},
	})
	commit(t, w2.a, "m.txt", "2\n", "main: update")
	wantOK(t, mustOp(t)(w2.m.Push(ctx, PushOptions{WorktreePath: w2.a})), "pushed main to origin")
	_ = w2.m.Close()
	if !slices.Equal(w2.projects.Calls, []string{"Refresh ra"}) {
		t.Errorf("project calls for default-branch push = %v, want [Refresh ra]", w2.projects.Calls)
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
