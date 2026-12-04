package project

import (
	"context"
	"errors"
	"os"
	"strings"
	"testing"
)

// A not-found error reads as a sentence once the CLI strips "not found: ", and a project
// whose folder is gone says so instead of "invalid branch name".
func TestProjectErrorWording(t *testing.T) {
	f := newFixture(t)
	h := startHarness(t, "", Options{})
	ctx := context.Background()
	r, err := h.store.Register(ctx, f.project)
	if err != nil {
		t.Fatal(err)
	}
	check := func(t *testing.T, err, wantIs error, want string) {
		t.Helper()
		if !errors.Is(err, wantIs) || !strings.Contains(err.Error(), want) {
			t.Fatalf("err = %v, want %v saying %q", err, wantIs, want)
		}
	}
	tests := []struct {
		name   string
		call   func() error
		wantIs error
		want   string
	}{
		{"an unknown project", func() error {
			_, err := h.store.CreateWorktree(ctx, CreateWorktreeOptions{ProjectID: "nope", Branch: "x"})
			return err
		}, ErrNotFound, `not found: no project "nope"`},
		{"an unknown worktree", func() error {
			return h.store.RemoveWorktree(ctx, RemoveWorktreeOptions{ProjectID: r.ID, Path: "/no/such/worktree"})
		}, ErrNotFound, `not found: no worktree "/no/such/worktree" in project ` + r.Name},
		{"a bad branch name on a repo that is there", func() error {
			_, err := h.store.CreateWorktree(ctx, CreateWorktreeOptions{ProjectID: r.ID, Branch: "a..b"})
			return err
		}, ErrInvalidArgument, `invalid branch name "a..b"`},
		{"a bad branch name to delete", func() error {
			_, err := h.store.DeleteBranch(ctx, DeleteBranchOptions{ProjectID: r.ID, Branch: "a..b"})
			return err
		}, ErrInvalidArgument, `invalid branch name "a..b"`},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) { check(t, tt.call(), tt.wantIs, tt.want) })
	}

	// The folder renamed away outside the app: both calls say so, not "invalid branch name".
	if err := os.Rename(f.project, f.project+"-moved"); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Rename(f.project+"-moved", f.project) })
	gone := r.Name + "'s folder is gone (" + r.Path + ")"
	t.Run("create a worktree, the folder gone", func(t *testing.T) {
		_, err := h.store.CreateWorktree(ctx, CreateWorktreeOptions{ProjectID: r.ID, Branch: "feature"})
		check(t, err, ErrFailedPrecondition, gone)
	})
	t.Run("delete a branch, the folder gone", func(t *testing.T) {
		_, err := h.store.DeleteBranch(ctx, DeleteBranchOptions{ProjectID: r.ID, Branch: "feature"})
		check(t, err, ErrFailedPrecondition, gone)
	})
}
