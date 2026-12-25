package command_test

import (
	"context"
	"errors"
	"testing"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
)

// Every project arg takes an id, a unique name, or a path inside the project.
func TestProjectArgsTakeNamesAndPaths(t *testing.T) {
	projects := []*v1.Project{
		{Id: "135656834808", Name: "repo", Worktrees: []*v1.Worktree{{Path: "/src/repo"}}},
		{Id: "p2", Name: "twin"}, {Id: "p3", Name: "twin"},
	}
	tests := []struct {
		name    string
		cmd     string
		args    map[string]string
		wantErr error
		wantReq any
	}{
		{name: "a name", cmd: "worktree.new", args: map[string]string{"project": "repo", "branch": "fz1"},
			wantReq: command.CreateWorktreeParams{ProjectID: "135656834808", Branch: "fz1", Fetch: true}},
		{name: "a path inside it", cmd: "git.fetch", args: map[string]string{"project": "/src/repo/sub"},
			wantReq: commandtest.RefreshProject{ID: "135656834808"}},
		{name: "an id", cmd: "git.fetch", args: map[string]string{"project": "p2"}, wantReq: commandtest.RefreshProject{ID: "p2"}},
		{name: "an ambiguous name", cmd: "git.fetch", args: map[string]string{"project": "twin"}, wantErr: command.ErrInvalidArgs},
		{name: "a path outside every project", cmd: "git.fetch", args: map[string]string{"project": "/elsewhere"}, wantErr: command.ErrInvalidArgs},
		// Anything else reaches the backend, which says it is not found.
		{name: "unknown passes through", cmd: "git.fetch", args: map[string]string{"project": "nope"}, wantReq: commandtest.RefreshProject{ID: "nope"}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			reg := newRegistry()
			b := &commandtest.Project{Projects: projects}
			if err := command.RegisterProject(reg, b, nil); err != nil {
				t.Fatal(err)
			}
			if err := command.RegisterGitOps(reg, command.GitOpsDeps{Backend: &commandtest.GitOps{}, Projects: b}); err != nil {
				t.Fatal(err)
			}
			_, err := reg.Invoke(context.Background(), command.Context{}, tt.cmd, tt.args)
			if !errors.Is(err, tt.wantErr) {
				t.Fatalf("err = %v, want %v", err, tt.wantErr)
			}
			if tt.wantReq == nil {
				return
			}
			reqs := b.Requests()
			if len(reqs) == 0 || !commandtest.Equal(reqs[len(reqs)-1], tt.wantReq) {
				t.Errorf("requests = %v, want last %v", reqs, tt.wantReq)
			}
		})
	}
}
