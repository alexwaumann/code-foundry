package command_test

import (
	"context"
	"errors"
	"strings"
	"testing"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
)

// worktree.delete takes its project from the worktree's path, and says which argument is
// missing when it cannot.
func TestWorktreeDeleteProject(t *testing.T) {
	projects := []*v1.Project{
		{Id: "r1", Name: "app", Path: "/src/app", Git: true, Worktrees: []*v1.Worktree{{Path: "/src/app"}, {Path: "/wt/app-fix", Branch: "cf/fix"}}},
		{Id: "r2", Name: "lib", Path: "/src/lib", Git: true, Worktrees: []*v1.Worktree{{Path: "/src/lib"}, {Path: "/wt/lib-fix"}}},
	}
	tests := []struct {
		name    string
		ctx     command.Context
		args    map[string]string
		wantReq command.RemoveWorktreeParams
		wantErr error
		// wantCode is the Connect code of an error that is not one of the registry's.
		wantCode connect.Code
		wantMsg  string // in the error
	}{
		{name: "the path names the project", args: map[string]string{"worktree": "/wt/lib-fix", "delete-branch": "true"},
			wantReq: command.RemoveWorktreeParams{ProjectID: "r2", Path: "/wt/lib-fix", DeleteBranch: true}},
		{name: "inside a thread, the context thread does not matter", ctx: command.Context{ActiveThreadID: "s-1"},
			args: map[string]string{"worktree": "/wt/app-fix"}, wantReq: command.RemoveWorktreeParams{ProjectID: "r1", Path: "/wt/app-fix"}},
		{name: "a path no project has, as one removed meanwhile", args: map[string]string{"worktree": "/elsewhere"}, wantCode: connect.CodeNotFound,
			wantMsg: "/elsewhere is not a worktree of a registered project"},
		{name: "no worktree", ctx: command.Context{ActiveProjectID: "r1", Window: true, ActiveView: "projects"}, wantErr: command.ErrNotApplicable,
			wantMsg: "give the worktree with --worktree"},
		{name: "no worktree from the CLI", ctx: command.Context{ActiveProjectID: "r1"}, wantErr: command.ErrInvalidArgs,
			wantMsg: "missing --worktree (default: the active worktree; there is none)"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			reg := newRegistry()
			p := &commandtest.Project{Projects: projects}
			if err := command.RegisterProject(reg, p, nil); err != nil {
				t.Fatal(err)
			}
			_, err := reg.Invoke(context.Background(), tt.ctx, "worktree.delete", tt.args, command.Confirmed(true))
			if tt.wantCode != 0 && connect.CodeOf(err) != tt.wantCode || tt.wantCode == 0 && !errors.Is(err, tt.wantErr) || (err != nil && !strings.Contains(err.Error(), tt.wantMsg)) {
				t.Fatalf("err = %v, want %v with %q", err, tt.wantErr, tt.wantMsg)
			}
			var got command.RemoveWorktreeParams
			for _, r := range p.Requests() {
				if rr, ok := r.(command.RemoveWorktreeParams); ok {
					got = rr
				}
			}
			if !commandtest.Equal(got, tt.wantReq) {
				t.Errorf("request = %v, want %v", got, tt.wantReq)
			}
		})
	}
}
