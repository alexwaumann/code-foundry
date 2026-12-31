package project

import (
	"context"
	"errors"
	"path/filepath"
	"strings"
	"testing"
)

// A deleted branch comes back at the commits DeleteBranch gave, here and on origin; one that
// exists again by then is refused with nothing changed, on either side.
func TestRestoreBranch(t *testing.T) {
	f := newFixture(t)
	h := startHarness(t, "", Options{})
	ctx := context.Background()
	r, err := h.store.Register(ctx, f.project)
	if err != nil {
		t.Fatal(err)
	}
	git(t, f.project, "checkout", "-q", "-b", "work")
	writeFile(t, filepath.Join(f.project, "w.txt"), "w\n")
	git(t, f.project, "add", ".")
	git(t, f.project, "commit", "-q", "-m", "work")
	git(t, f.project, "push", "-q", "-u", "origin", "work")
	git(t, f.project, "checkout", "-q", "main")
	tip := git(t, f.project, "rev-parse", "work")

	del, err := h.store.DeleteBranch(ctx, DeleteBranchOptions{ProjectID: r.ID, Branch: "work", Force: true})
	if err != nil || del.LocalTip != tip {
		t.Fatalf("delete = %+v, %v; want the tip %s", del, err, tip)
	}
	// Origin still has it: making it again there is refused, and the local side is left too.
	_, err = h.store.RestoreBranch(ctx, RestoreBranchOptions{ProjectID: r.ID, Branch: "work", Commit: del.LocalTip, OriginCommit: del.LocalTip})
	if !errors.Is(err, ErrFailedPrecondition) || !strings.Contains(err.Error(), "exists again on origin; nothing changed") {
		t.Fatalf("restore onto origin's branch: %v", err)
	}
	if out := git(t, f.project, "branch", "--list", "work"); out != "" {
		t.Fatalf("a refused restore made the local branch: %q", out)
	}
	got, err := h.store.RestoreBranch(ctx, RestoreBranchOptions{ProjectID: r.ID, Branch: "work", Commit: del.LocalTip})
	if err != nil || got != (RestoreBranchResult{Local: true}) {
		t.Fatalf("restore = %+v, %v", got, err)
	}
	if now := git(t, f.project, "rev-parse", "work"); now != tip {
		t.Fatalf("work is at %s, want %s", now, tip)
	}
	// It is there again: a second Undo changes nothing.
	if _, err := h.store.RestoreBranch(ctx, RestoreBranchOptions{ProjectID: r.ID, Branch: "work", Commit: del.LocalTip}); !errors.Is(err, ErrFailedPrecondition) || !strings.Contains(err.Error(), "exists again here") {
		t.Fatalf("restore over the branch: %v", err)
	}

	// Both sides, merged: both come back.
	del, err = h.store.DeleteBranch(ctx, DeleteBranchOptions{ProjectID: r.ID, Branch: "work", Remote: true, Force: true})
	if err != nil {
		t.Fatal(err)
	}
	got, err = h.store.RestoreBranch(ctx, RestoreBranchOptions{ProjectID: r.ID, Branch: "work", Commit: del.LocalTip, OriginCommit: tip})
	if err != nil || got != (RestoreBranchResult{Local: true, Remote: true}) {
		t.Fatalf("restore both = %+v, %v", got, err)
	}
	if heads := git(t, f.project, "ls-remote", "--heads", "origin", "work"); !strings.HasPrefix(heads, tip) {
		t.Fatalf("origin's work = %q, want %s", heads, tip)
	}

	for name, o := range map[string]RestoreBranchOptions{
		"no commit":       {Branch: "gone"},
		"an option":       {Branch: "-D", Commit: tip},
		"a commit option": {Branch: "gone", Commit: "--all"},
	} {
		o.ProjectID = r.ID
		if _, err := h.store.RestoreBranch(ctx, o); !errors.Is(err, ErrInvalidArgument) {
			t.Errorf("%s: %v", name, err)
		}
	}
	if _, err := h.store.RestoreBranch(ctx, RestoreBranchOptions{ProjectID: r.ID, Branch: "gone", Commit: strings.Repeat("e", 40)}); !errors.Is(err, ErrFailedPrecondition) {
		t.Errorf("a commit git does not have: %v", err)
	}
}

// LostCommits counts what only the branch has: nothing for one whose commits another branch,
// origin's copy or a tag holds.
func TestLostCommits(t *testing.T) {
	f := newFixture(t)
	h := startHarness(t, "", Options{})
	ctx := context.Background()
	r, err := h.store.Register(ctx, f.project)
	if err != nil {
		t.Fatal(err)
	}
	commit := func(name string) {
		writeFile(t, filepath.Join(f.project, name), name+"\n")
		git(t, f.project, "add", ".")
		git(t, f.project, "commit", "-q", "-m", name)
	}
	git(t, f.project, "checkout", "-q", "-b", "three")
	commit("a")
	commit("b")
	commit("c")
	git(t, f.project, "checkout", "-q", "-b", "pushed", "main")
	commit("p")
	git(t, f.project, "push", "-q", "origin", "pushed")
	commit("q")
	git(t, f.project, "checkout", "-q", "-b", "tagged", "main")
	commit("t")
	git(t, f.project, "tag", "v1")
	git(t, f.project, "checkout", "-q", "main")
	git(t, f.project, "branch", "merged")

	for _, tt := range []struct {
		branch string
		remote bool
		want   int
	}{
		{"three", false, 3},
		{"pushed", false, 1}, // p is on origin's copy, which stays
		{"pushed", true, 2},  // which goes too
		{"tagged", false, 0},
		{"merged", false, 0},
	} {
		if n, err := h.store.LostCommits(ctx, r.ID, tt.branch, tt.remote); err != nil || n != tt.want {
			t.Errorf("LostCommits(%s, remote %t) = %d, %v; want %d", tt.branch, tt.remote, n, err, tt.want)
		}
	}
	if _, err := h.store.LostCommits(ctx, r.ID, "nope", true); !errors.Is(err, ErrNotFound) {
		t.Errorf("unknown branch: %v", err)
	}
}
