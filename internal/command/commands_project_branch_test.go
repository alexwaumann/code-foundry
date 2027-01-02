package command_test

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/internal/db/dbtest"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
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

// branchUndoEnv is a registry over the project fake p, with the undo store that its delete
// records in, as the daemon has them.
func branchUndoEnv(t *testing.T, p *commandtest.Project) (*command.Registry, *undo.Manager) {
	t.Helper()
	reg := newRegistry()
	undos := undo.New(undo.Options{DB: dbtest.Open(t)})
	if err := errors.Join(command.RegisterUndo(reg, undos, plugin.CommandErrorCode), command.RegisterProject(reg, p, nil)); err != nil {
		t.Fatal(err)
	}
	undos.SetRules(reg.UndoRules())
	return reg, undos
}

// restores are the calls of RestoreBranch that p had, in order.
func restores(p *commandtest.Project) []command.RestoreBranchParams {
	var out []command.RestoreBranchParams
	for _, r := range p.Requests() {
		if d, ok := r.(command.RestoreBranchParams); ok {
			out = append(out, d)
		}
	}
	return out
}

// A deleted branch comes back with the delete's undo, here and on origin, at the commits the delete
// recorded; what it did on GitHub stays, and its answer says so.
func TestProjectBranchDeleteUndo(t *testing.T) {
	projects := []*v1.Project{{Id: "r1", Name: "app", Git: true}}
	p := &commandtest.Project{Projects: projects, DeletedBranch: &command.DeleteBranchResult{
		LocalDeleted: true, RemoteDeleted: true, LocalCommit: "aaa", RemoteCommit: "bbb", MovedPullRequests: []int32{7}, MovedTo: "main"}}
	reg, _ := branchUndoEnv(t, p)
	res, err := reg.Invoke(t.Context(), window, "git.branch.delete", map[string]string{"project": "app", "branch": "cf/x", "remote": "true"})
	if err != nil {
		t.Fatal(err)
	}
	if res.Message != "deleted branch cf/x locally and on origin; moved #7 to main" {
		t.Errorf("message %q: the undo is the way back, not a call to copy", res.Message)
	}
	u := res.Undo
	if u == nil || u.Label != "Deleted branch “cf/x” here and on origin" || u.Loses != "Pull requests moved off it stay where they went" || u.Class != pageapi.UndoCompensating {
		t.Fatalf("undo %+v", u)
	}
	back, err := reg.Invoke(t.Context(), window, "undo.run", map[string]string{"undo": u.UndoID})
	if err != nil {
		t.Fatal(err)
	}
	if ran := back.JSON.(pageapi.UndoRan); !slices.Equal(ran.Done, []string{"cf/x", "origin/cf/x"}) || len(ran.Refused) != 0 {
		t.Errorf("ran %+v", ran)
	}
	want := []command.RestoreBranchParams{{ProjectID: "r1", Branch: "cf/x", Commit: "aaa"}, {ProjectID: "r1", Branch: "cf/x", OriginCommit: "bbb"}}
	if got := restores(p); !slices.Equal(got, want) {
		t.Errorf("restored %+v, want %+v", got, want)
	}

	// Without origin it takes nothing back on GitHub, so it loses nothing.
	p = &commandtest.Project{Projects: projects, DeletedBranch: &command.DeleteBranchResult{LocalDeleted: true, LocalCommit: "aaa"}}
	reg, _ = branchUndoEnv(t, p)
	res, err = reg.Invoke(t.Context(), window, "git.branch.delete", map[string]string{"project": "r1", "branch": "cf/x"})
	if err != nil || res.Undo == nil || res.Undo.Label != "Deleted branch “cf/x”" || res.Undo.Loses != "" {
		t.Fatalf("undo %+v, %v", res.Undo, err)
	}
}

// A branch made again since the delete is left as it is: by hand, or by a way back that found it
// there after all.
func TestProjectBranchDeleteUndoLeavesABranchMadeAgain(t *testing.T) {
	projects := []*v1.Project{{Id: "r1", Name: "app", Git: true}}
	for name, p := range map[string]*commandtest.Project{
		"made again by hand": {BranchWhere: map[string]undo.Where{"origin/cf/x": undo.Moved}},
		// Gone as the undo looked, there as its store made it: the store's lock decides.
		"made again as the way back ran": {RestoreErr: fmt.Errorf("%w: cf/x exists again on origin; nothing changed", undo.ErrMoved)},
	} {
		t.Run(name, func(t *testing.T) {
			p.Projects = projects
			p.DeletedBranch = &command.DeleteBranchResult{RemoteDeleted: true, RemoteCommit: "bbb"}
			reg, _ := branchUndoEnv(t, p)
			res, err := reg.Invoke(t.Context(), window, "git.branch.delete", map[string]string{"project": "r1", "branch": "cf/x", "remote": "true"})
			if err != nil {
				t.Fatal(err)
			}
			back, err := reg.Invoke(t.Context(), window, "undo.run", map[string]string{"undo": res.Undo.UndoID})
			if err != nil {
				t.Fatal(err)
			}
			ran := back.JSON.(pageapi.UndoRan)
			if len(ran.Done) != 0 || len(ran.Refused) != 1 || ran.Refused[0].Code != pageapi.Changed || back.ExitCode != 1 {
				t.Errorf("ran %+v exit %d", ran, back.ExitCode)
			}
		})
	}
}

// git.branch.restore is an undo's way back: nobody calls it with commits of their own, the window
// and the user's terminal included.
func TestProjectBranchRestoreIsTheUndosAlone(t *testing.T) {
	reg, _ := branchUndoEnv(t, &commandtest.Project{Projects: []*v1.Project{{Id: "r1", Name: "app", Git: true}}})
	args := map[string]string{"project": "r1", "branch": "cf/x", "commit": "aaa"}
	for name, by := range map[string]command.Context{"the window": window, "the terminal": cli, "a thread": byThread("s-1")} {
		_, err := reg.Invoke(t.Context(), by, "git.branch.restore", args, command.Confirmed(true))
		var absent *command.AbsentError
		if !errors.As(err, &absent) || !absent.Internal || !strings.Contains(err.Error(), "is an undo's way back: only undo run runs it") {
			t.Errorf("%s: %v", name, err)
		}
	}
}
