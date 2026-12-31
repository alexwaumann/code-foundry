package project

import (
	"context"
	"errors"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
)

// DeleteBranch deletes a branch whose worktree is gone, locally and (with Remote) on
// origin; an unmerged branch only with Force; the default branch and a checked-out one
// are refused.
func TestDeleteBranch(t *testing.T) {
	f := newFixture(t)
	h := startHarness(t, "", Options{})
	ctx := context.Background()
	r, err := h.store.Register(ctx, f.project)
	if err != nil {
		t.Fatal(err)
	}
	git(t, f.project, "branch", "merged")
	git(t, f.project, "checkout", "-q", "-b", "unmerged")
	writeFile(t, filepath.Join(f.project, "u.txt"), "u\n")
	git(t, f.project, "add", ".")
	git(t, f.project, "commit", "-q", "-m", "unmerged work")
	git(t, f.project, "checkout", "-q", "main")
	git(t, f.project, "branch", "pushed")
	git(t, f.project, "push", "-q", "origin", "pushed")
	git(t, f.other, "push", "-q", "origin", "main:remote-only")
	// Pushed, so `git branch -d` alone would pass it (merged into its own upstream).
	git(t, f.project, "checkout", "-q", "-b", "pushed-unmerged")
	writeFile(t, filepath.Join(f.project, "p.txt"), "p\n")
	git(t, f.project, "add", ".")
	git(t, f.project, "commit", "-q", "-m", "pushed, never merged")
	git(t, f.project, "push", "-q", "-u", "origin", "pushed-unmerged")
	// Squash-merged into origin's main: its commits are not ancestors, its changes are in.
	git(t, f.project, "checkout", "-q", "-b", "squashed", "main")
	writeFile(t, filepath.Join(f.project, "s.txt"), "s\n")
	git(t, f.project, "add", ".")
	git(t, f.project, "commit", "-q", "-m", "squashed work")
	git(t, f.project, "checkout", "-q", "main")
	git(t, f.other, "pull", "-q", "origin", "main")
	writeFile(t, filepath.Join(f.other, "s.txt"), "s\n")
	git(t, f.other, "add", ".")
	git(t, f.other, "commit", "-q", "-m", "squash merge")
	git(t, f.other, "push", "-q", "origin", "main")
	// Only on origin, holding a commit nobody merged; the project never fetched it.
	git(t, f.other, "checkout", "-q", "-b", "colleague")
	writeFile(t, filepath.Join(f.other, "c.txt"), "c\n")
	git(t, f.other, "add", ".")
	git(t, f.other, "commit", "-q", "-m", "colleague's work")
	git(t, f.other, "push", "-q", "origin", "colleague")
	if _, err := h.store.CreateWorktree(ctx, CreateWorktreeOptions{ProjectID: r.ID, Branch: "checked"}); err != nil {
		t.Fatal(err)
	}

	// In order: each step sees the ones before.
	steps := []struct {
		name    string
		o       DeleteBranchOptions
		want    DeleteBranchResult
		wantErr error
		msg     string // in the error
	}{
		{name: "merged", o: DeleteBranchOptions{Branch: "merged"}, want: DeleteBranchResult{Local: true}},
		{name: "unmerged without force", o: DeleteBranchOptions{Branch: "unmerged"}, wantErr: ErrFailedPrecondition},
		{name: "unmerged with force", o: DeleteBranchOptions{Branch: "unmerged", Force: true}, want: DeleteBranchResult{Local: true}},
		{name: "pushed but unmerged", o: DeleteBranchOptions{Branch: "pushed-unmerged", Remote: true}, wantErr: ErrFailedPrecondition, msg: "branch pushed-unmerged has 1 commit not in origin/main; --force"},
		{name: "pushed but unmerged, local only", o: DeleteBranchOptions{Branch: "pushed-unmerged"}, wantErr: ErrFailedPrecondition},
		{name: "unmerged on origin only", o: DeleteBranchOptions{Branch: "colleague", Remote: true}, wantErr: ErrFailedPrecondition, msg: "origin's colleague has 1 commit not in origin/main"},
		{name: "squash-merged (origin's main fetched to see it)", o: DeleteBranchOptions{Branch: "squashed"}, want: DeleteBranchResult{Local: true}},
		{name: "local and origin", o: DeleteBranchOptions{Branch: "pushed", Remote: true}, want: DeleteBranchResult{Local: true, Remote: true}},
		{name: "origin only", o: DeleteBranchOptions{Branch: "remote-only", Remote: true}, want: DeleteBranchResult{Remote: true}},
		{name: "gone everywhere", o: DeleteBranchOptions{Branch: "pushed", Remote: true}, wantErr: ErrNotFound},
		{name: "checked out in a worktree", o: DeleteBranchOptions{Branch: "checked", Force: true}, wantErr: ErrFailedPrecondition},
		{name: "the default branch", o: DeleteBranchOptions{Branch: "main", Force: true}, wantErr: ErrInvalidArgument},
		{name: "an option for a name", o: DeleteBranchOptions{Branch: "-D"}, wantErr: ErrInvalidArgument},
		{name: "not a ref name", o: DeleteBranchOptions{Branch: "a..b"}, wantErr: ErrInvalidArgument},
		{name: "unknown", o: DeleteBranchOptions{Branch: "nope"}, wantErr: ErrNotFound},
	}
	for _, s := range steps {
		s.o.ProjectID = r.ID
		got, err := h.store.DeleteBranch(ctx, s.o)
		// Each tip that went is given, for RestoreBranch (TestRestoreBranch).
		if (got.LocalTip != "") != got.Local || (got.RemoteTip != "") != got.Remote {
			t.Errorf("%s: tips %+v", s.name, got)
		}
		got.LocalTip, got.RemoteTip = "", ""
		if !errors.Is(err, s.wantErr) || got != s.want || (s.msg != "" && !strings.Contains(err.Error(), s.msg)) {
			t.Fatalf("%s: DeleteBranch = %+v, %v; want %+v, %v (%q)", s.name, got, err, s.want, s.wantErr, s.msg)
		}
	}
	for _, b := range []string{"merged", "unmerged", "pushed", "squashed"} {
		if out := git(t, f.project, "branch", "--list", b); out != "" {
			t.Errorf("branch %s still here: %q", b, out)
		}
	}
	if out := git(t, f.project, "branch", "--list", "pushed-unmerged"); out == "" {
		t.Error("unmerged pushed branch deleted without force")
	}
	heads := strings.Fields(git(t, f.project, "ls-remote", "--heads", "origin"))
	if !slices.Contains(heads, "refs/heads/main") || slices.Contains(heads, "refs/heads/pushed") || slices.Contains(heads, "refs/heads/remote-only") ||
		!slices.Contains(heads, "refs/heads/pushed-unmerged") || !slices.Contains(heads, "refs/heads/colleague") {
		t.Errorf("origin heads = %q", heads)
	}
	// Force deletes unmerged work on both sides, and keeps both tips for git.branch.restore.
	got, err := h.store.DeleteBranch(ctx, DeleteBranchOptions{ProjectID: r.ID, Branch: "pushed-unmerged", Remote: true, Force: true})
	if err != nil || !got.Local || !got.Remote || got.LocalTip == "" || got.RemoteTip == "" {
		t.Errorf("forced delete = %+v, %v", got, err)
	}
	if _, err := h.store.DeleteBranch(ctx, DeleteBranchOptions{ProjectID: "nope", Branch: "x"}); !errors.Is(err, ErrNotFound) {
		t.Errorf("unknown project: %v", err)
	}
}

// onGitHub is a runner whose origin pushes to acme/app on GitHub, as far as git tells.
type onGitHub struct{ Runner }

func (r onGitHub) Run(ctx context.Context, dir string, args ...string) ([]byte, error) {
	if slices.Equal(args, []string{"remote", "get-url", "--push", "origin"}) {
		return []byte("git@github.com:acme/app.git\n"), nil
	}
	return r.Runner.Run(ctx, dir, args...)
}

// Before a branch goes from an origin on GitHub, BeforeOrigin hears of it with nothing deleted
// yet, and its error keeps the branch in both places. A delete that would be refused anyway, or
// that leaves origin alone, does not call it.
func TestDeleteBranchBeforeOrigin(t *testing.T) {
	refused := errors.New("kept for a pull request")
	const merged, unmerged, here, checked = "merged", "unmerged", "here", "checked"
	tests := []struct {
		name      string
		o         DeleteBranchOptions
		elsewhere bool // origin is not on GitHub
		answer    error
		called    *OriginBranch
		wantErr   error
		deleted   bool // in both places
	}{
		{name: "merged", o: DeleteBranchOptions{Branch: merged, Remote: true}, called: &OriginBranch{Slug: "acme/app", Branch: merged, Into: "main"}, deleted: true},
		{name: "it fails", o: DeleteBranchOptions{Branch: merged, Remote: true}, answer: refused, called: &OriginBranch{Slug: "acme/app", Branch: merged, Into: "main"}, wantErr: refused},
		{name: "forced", o: DeleteBranchOptions{Branch: unmerged, Remote: true, Force: true}, called: &OriginBranch{Slug: "acme/app", Branch: unmerged}, deleted: true},
		{name: "not merged", o: DeleteBranchOptions{Branch: unmerged, Remote: true}, wantErr: ErrFailedPrecondition},
		{name: "a worktree has it", o: DeleteBranchOptions{Branch: checked, Remote: true}, wantErr: ErrFailedPrecondition},
		{name: "here only", o: DeleteBranchOptions{Branch: merged}},
		{name: "origin does not have it", o: DeleteBranchOptions{Branch: here, Remote: true}},
		{name: "not on GitHub", o: DeleteBranchOptions{Branch: merged, Remote: true}, elsewhere: true, deleted: true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			f := newFixture(t)
			var opts Options
			if !tt.elsewhere {
				opts.Runner = onGitHub{ExecRunner{}}
			}
			h := startHarness(t, "", opts)
			r, err := h.store.Register(t.Context(), f.project)
			if err != nil {
				t.Fatal(err)
			}
			git(t, f.project, "branch", here)
			git(t, f.project, "branch", merged)
			git(t, f.project, "checkout", "-q", "-b", unmerged)
			git(t, f.project, "commit", "-q", "--allow-empty", "-m", "work")
			writeFile(t, filepath.Join(f.project, "u.txt"), "u\n")
			git(t, f.project, "add", ".")
			git(t, f.project, "commit", "-q", "-m", "more work")
			git(t, f.project, "checkout", "-q", "main")
			git(t, f.project, "worktree", "add", "-q", "-b", checked, filepath.Join(f.base, "checked"))
			git(t, f.project, "push", "-q", "origin", merged, unmerged, checked)
			there := func() (local, origin bool) {
				heads := strings.Fields(git(t, f.project, "ls-remote", "--heads", "origin"))
				return git(t, f.project, "branch", "--list", tt.o.Branch) != "", slices.Contains(heads, "refs/heads/"+tt.o.Branch)
			}

			var called *OriginBranch
			tt.o.ProjectID = r.ID
			tt.o.BeforeOrigin = func(_ context.Context, b OriginBranch) error {
				called = &b
				if local, origin := there(); !local || !origin {
					t.Errorf("already deleted: local %t, origin %t", !local, !origin)
				}
				return tt.answer
			}
			_, err = h.store.DeleteBranch(t.Context(), tt.o)
			if !errors.Is(err, tt.wantErr) {
				t.Fatalf("err = %v, want %v", err, tt.wantErr)
			}
			if !reflect.DeepEqual(called, tt.called) {
				t.Errorf("called with %+v, want %+v", called, tt.called)
			}
			if local, origin := there(); (tt.deleted || tt.wantErr != nil) && (local == tt.deleted || origin == tt.deleted) {
				t.Errorf("here %t, on origin %t, want deleted %t", local, origin, tt.deleted)
			}
		})
	}
}

// RemoveWorktree's DeleteBranch deletes only a merged branch unless Force; an unmerged
// one is kept after the worktree is removed, and the error says so.
func TestRemoveWorktreeDeleteBranch(t *testing.T) {
	f := newFixture(t)
	h := startHarness(t, "", Options{})
	ctx := context.Background()
	r, err := h.store.Register(ctx, f.project)
	if err != nil {
		t.Fatal(err)
	}
	mk := func(branch string, commit bool) Worktree {
		t.Helper()
		w, err := h.store.CreateWorktree(ctx, CreateWorktreeOptions{ProjectID: r.ID, Branch: branch})
		if err != nil {
			t.Fatal(err)
		}
		if commit {
			writeFile(t, filepath.Join(w.Path, branch+".txt"), "work\n")
			git(t, w.Path, "add", ".")
			git(t, w.Path, "commit", "-q", "-m", "unpushed work")
		}
		return w
	}
	cases := []struct {
		branch        string
		commit, force bool
		wantErr       error
		kept          bool
	}{
		{branch: "no-commits"},
		{branch: "unmerged", commit: true, wantErr: ErrFailedPrecondition, kept: true},
		{branch: "unmerged-forced", commit: true, force: true},
	}
	for _, c := range cases {
		w := mk(c.branch, c.commit)
		told := ""
		err := h.store.RemoveWorktree(ctx, RemoveWorktreeOptions{ProjectID: r.ID, Path: w.Path, DeleteBranch: true, Force: c.force, Removed: func(w Worktree) {
			told = w.Branch
			if git(t, f.project, "branch", "--list", w.Branch) == "" {
				t.Errorf("%s: its branch went before anybody was told", w.Branch)
			}
		}})
		if told != c.branch {
			t.Errorf("%s: told that the worktree of %q went", c.branch, told)
		}
		if !errors.Is(err, c.wantErr) {
			t.Fatalf("%s: RemoveWorktree = %v; want %v", c.branch, err, c.wantErr)
		}
		if c.kept && !strings.Contains(err.Error(), "kept branch "+c.branch+": it has 1 commit not in origin/main") {
			t.Errorf("%s: error %q does not say the branch was kept", c.branch, err)
		}
		if _, ok := h.store.Snapshot().Worktree(r.ID, w.Path); ok {
			t.Errorf("%s: worktree still listed", c.branch)
		}
		if got := git(t, f.project, "branch", "--list", c.branch) != ""; got != c.kept {
			t.Errorf("%s: branch kept = %v; want %v", c.branch, got, c.kept)
		}
	}
}
