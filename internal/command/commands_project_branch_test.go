package command_test

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
)

// git.branch.delete deletes a branch whose worktree is gone, the project by id
// or name.
func TestProjectBranchDelete(t *testing.T) {
	projects := []*v1.Project{
		{Id: "r1", Name: "app", Git: true}, {Id: "r2", Name: "twin", Git: true}, {Id: "r3", Name: "twin", Git: true},
	}
	tests := []struct {
		name        string
		ctx         command.Context
		args        map[string]string
		confirmed   bool
		wantReq     command.DeleteBranchParams
		wantMsg     string
		wantErr     error
		wantConfirm string
		answer      *command.DeleteBranchResult // nil: what was asked for is deleted
		lost        map[string]int              // LostCommits' answers
		lostErr     error
		lostWait    time.Duration
	}{
		{name: "by id", args: map[string]string{"project": "r1", "branch": "cf/x"}, confirmed: true,
			wantReq: command.DeleteBranchParams{ProjectID: "r1", Branch: "cf/x"}, wantMsg: "deleted branch cf/x locally"},
		{name: "by name, forced, with origin", args: map[string]string{"project": "app", "branch": "cf/x", "force": "true", "remote": "true"},
			confirmed: true, wantReq: command.DeleteBranchParams{ProjectID: "r1", Branch: "cf/x", Force: true, Remote: true},
			wantMsg: "deleted branch cf/x locally and on origin"},
		{name: "pull requests based on it moved", args: map[string]string{"project": "r1", "branch": "cf/x", "remote": "true"}, confirmed: true,
			answer:  &command.DeleteBranchResult{LocalDeleted: true, RemoteDeleted: true, MovedPullRequests: []int32{7, 9}, MovedTo: "main"},
			wantReq: command.DeleteBranchParams{ProjectID: "r1", Branch: "cf/x", Remote: true},
			wantMsg: "deleted branch cf/x locally and on origin; moved #7, #9 to main"},
		{name: "pull requests based on it closed", args: map[string]string{"project": "r1", "branch": "cf/x", "remote": "true", "force": "true"}, confirmed: true,
			answer:  &command.DeleteBranchResult{RemoteDeleted: true, ClosedPullRequests: []int32{7, 9}},
			wantReq: command.DeleteBranchParams{ProjectID: "r1", Branch: "cf/x", Remote: true, Force: true},
			wantMsg: "deleted branch cf/x on origin; GitHub closes #7, #9, based on it"},
		{name: "the context project", ctx: command.Context{ActiveProjectID: "r1"}, args: map[string]string{"branch": "cf/x"}, confirmed: true,
			wantReq: command.DeleteBranchParams{ProjectID: "r1", Branch: "cf/x"}},
		// Without force only a merged branch goes, which loses nothing: it asks nothing.
		{name: "merged: no question", args: map[string]string{"project": "r1", "branch": "cf/x"},
			wantReq: command.DeleteBranchParams{ProjectID: "r1", Branch: "cf/x"}, wantMsg: "deleted branch cf/x locally"},
		{name: "forced: asks first, counting what is lost", args: map[string]string{"project": "r1", "branch": "cf/x", "force": "true"}, lost: map[string]int{"cf/x": 3},
			wantConfirm: "Delete “cf/x”?\n3 commits are on no other branch and are lost."},
		{name: "forced, one commit", args: map[string]string{"project": "r1", "branch": "cf/x", "force": "true"}, lost: map[string]int{"cf/x": 1},
			wantConfirm: "Delete “cf/x”?\n1 commit is on no other branch and is lost."},
		// Its commits are on other branches: nothing is lost, so nothing is asked.
		{name: "forced, nothing lost: no question", args: map[string]string{"project": "r1", "branch": "cf/x", "force": "true"}, lost: map[string]int{"cf/x": 0},
			wantReq: command.DeleteBranchParams{ProjectID: "r1", Branch: "cf/x", Force: true}, wantMsg: "deleted branch cf/x locally"},
		// On origin GitHub closes the open pull requests based on it: that asks, lost commits or not.
		{name: "forced with origin, nothing lost: asks for the pull requests", args: map[string]string{"project": "r1", "branch": "cf/x", "force": "true", "remote": "true"}, lost: map[string]int{"cf/x": 0},
			wantConfirm: "Delete “cf/x” here and on origin?\nIts commits are all on other branches too, and open pull requests based on it are closed."},
		{name: "forced, with origin: asks first", args: map[string]string{"project": "app", "branch": "cf/x", "force": "true", "remote": "true"}, lost: map[string]int{"cf/x": 2},
			wantConfirm: "Delete “cf/x” here and on origin?\n2 commits are on no other branch and are lost, and open pull requests based on it are closed."},
		{name: "forced, the count failed: asks without it", args: map[string]string{"project": "r1", "branch": "cf/x", "force": "true"}, lostErr: errors.New("git broke"),
			wantConfirm: "Delete “cf/x”?\nIts commits that are on no other branch are lost."},
		// The question does not wait for a slow count: it goes without it.
		{name: "forced, a slow count: asks without it", args: map[string]string{"project": "r1", "branch": "cf/x", "force": "true"}, lost: map[string]int{"cf/x": 3}, lostWait: time.Minute,
			wantConfirm: "Delete “cf/x”?\nIts commits that are on no other branch are lost."},
		{name: "the commits for the way back", args: map[string]string{"project": "r1", "branch": "cf/x", "remote": "true"}, confirmed: true,
			answer:  &command.DeleteBranchResult{LocalDeleted: true, RemoteDeleted: true, LocalCommit: "aaa", RemoteCommit: "bbb"},
			wantReq: command.DeleteBranchParams{ProjectID: "r1", Branch: "cf/x", Remote: true},
			wantMsg: "deleted branch cf/x locally and on origin; git.branch.restore cf/x --project r1 --commit aaa --origin-commit bbb makes it again"},
		{name: "an unknown project", args: map[string]string{"project": "nope", "branch": "cf/x"}, confirmed: true, wantErr: command.ErrInvalidArgs},
		{name: "two projects of that name", args: map[string]string{"project": "twin", "branch": "cf/x"}, confirmed: true, wantErr: command.ErrInvalidArgs},
		{name: "no branch", args: map[string]string{"project": "r1"}, confirmed: true, wantErr: command.ErrInvalidArgs},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			reg := newRegistry()
			p := &commandtest.Project{Projects: projects, DeletedBranch: tt.answer, Lost: tt.lost, LostErr: tt.lostErr, LostWait: tt.lostWait}
			if err := command.RegisterProject(reg, p, nil); err != nil {
				t.Fatal(err)
			}
			start := time.Now()
			res, err := reg.Invoke(context.Background(), tt.ctx, "git.branch.delete", tt.args, command.Confirmed(tt.confirmed))
			if waited := time.Since(start); waited > 10*time.Second {
				t.Errorf("the question waited %v for the count", waited)
			}
			var ce *command.ConfirmError
			switch {
			case tt.wantConfirm != "":
				if !errors.As(err, &ce) || ce.Text() != tt.wantConfirm || ce.Label != "Delete branch" {
					t.Fatalf("err = %#v, want the confirmation %q labelled Delete branch", err, tt.wantConfirm)
				}
				return
			case !errors.Is(err, tt.wantErr):
				t.Fatalf("err = %v, want %v", err, tt.wantErr)
			case err != nil:
				return
			}
			if !strings.HasPrefix(res.Message, tt.wantMsg) {
				t.Errorf("message = %q, want %q", res.Message, tt.wantMsg)
			}
			var got command.DeleteBranchParams
			for _, r := range p.Requests() {
				if d, ok := r.(command.DeleteBranchParams); ok {
					got = d
				}
			}
			if !commandtest.Equal(got, tt.wantReq) {
				t.Errorf("request = %v, want %v", got, tt.wantReq)
			}
		})
	}
}

// git.branch.restore makes a deleted branch again at the commits given, and refuses a call that
// gives none.
func TestProjectBranchRestore(t *testing.T) {
	projects := []*v1.Project{{Id: "r1", Name: "app", Git: true}}
	tests := []struct {
		name    string
		args    map[string]string
		err     error // RestoreBranch's
		wantReq command.RestoreBranchParams
		wantMsg string
		wantErr error
	}{
		{name: "here", args: map[string]string{"project": "app", "branch": "cf/x", "commit": "aaa"},
			wantReq: command.RestoreBranchParams{ProjectID: "r1", Branch: "cf/x", Commit: "aaa"}, wantMsg: "made branch cf/x again here at aaa"},
		{name: "here and on origin", args: map[string]string{"project": "r1", "branch": "cf/x", "commit": "aaa", "origin-commit": "bbb"},
			wantReq: command.RestoreBranchParams{ProjectID: "r1", Branch: "cf/x", Commit: "aaa", OriginCommit: "bbb"},
			wantMsg: "made branch cf/x again here at aaa and on origin at bbb"},
		{name: "no commit", args: map[string]string{"project": "r1", "branch": "cf/x"}, wantErr: command.ErrInvalidArgs},
		{name: "it exists again", args: map[string]string{"project": "r1", "branch": "cf/x", "commit": "aaa"},
			err: errors.New("cf/x exists again here; nothing changed")},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			reg := newRegistry()
			p := &commandtest.Project{Projects: projects, RestoreErr: tt.err}
			if err := command.RegisterProject(reg, p, nil); err != nil {
				t.Fatal(err)
			}
			res, err := reg.Invoke(context.Background(), command.Context{}, "git.branch.restore", tt.args)
			switch {
			case tt.err != nil:
				if err == nil || !strings.Contains(err.Error(), "exists again here; nothing changed") {
					t.Fatalf("err = %v, want the store's refusal", err)
				}
				return
			case !errors.Is(err, tt.wantErr):
				t.Fatalf("err = %v, want %v", err, tt.wantErr)
			case err != nil:
				return
			}
			if res.Message != tt.wantMsg {
				t.Errorf("message = %q, want %q", res.Message, tt.wantMsg)
			}
			var got command.RestoreBranchParams
			for _, r := range p.Requests() {
				if d, ok := r.(command.RestoreBranchParams); ok {
					got = d
				}
			}
			if !commandtest.Equal(got, tt.wantReq) {
				t.Errorf("request = %v, want %v", got, tt.wantReq)
			}
		})
	}
}
