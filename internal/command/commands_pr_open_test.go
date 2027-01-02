package command_test

import (
	"context"
	"errors"
	"testing"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// newPROpenRegistry registers the view commands with the git deps of newGitOpsRegistry: /gh is
// on GitHub, /wt has a remote that is not GitHub's, /local none, /plain is no git repository, and
// a path in none of them is in no project.
func newPROpenRegistry(t *testing.T) (*command.Registry, *commandtest.GitOps) {
	t.Helper()
	reg, be := newRegistry(), &commandtest.GitOps{}
	root := func(c command.Context) string {
		for _, r := range []string{"/gh", "/local", "/plain", "/wt"} {
			if p := c.ActiveWorktreePath; p == r || len(p) > len(r) && p[:len(r)+1] == r+"/" {
				return r
			}
		}
		return ""
	}
	git := command.GitOpsDeps{
		Backend:    be,
		GitHubSlug: func(c command.Context) string { return map[string]string{"/gh": "me/repo"}[root(c)] },
		LocalOnly:  func(c command.Context) bool { return root(c) == "/local" || root(c) == "/plain" },
		NotGit:     func(c command.Context) bool { return root(c) == "/plain" },
		Outside:    func(c command.Context) bool { return c.ActiveWorktreePath != "" && root(c) == "" },
	}
	prs := &commandtest.PullRequestChecks{Res: &command.GetPullRequestResult{PullRequest: &v1.PullRequest{RepoSlug: "Acme/Web"}}}
	if err := command.RegisterView(reg, command.ViewDeps{Browser: be, GitHub: git.GitHubCheck, PullRequests: prs}); err != nil {
		t.Fatal(err)
	}
	return reg, be
}

// pr.open --browser is what pr.open was as a git command: the branch's pull request on GitHub,
// refused for the same reasons, from the same contexts, with nothing run. With a number it opens
// that one's page.
func TestPROpenInBrowser(t *testing.T) {
	tests := []struct {
		name    string
		ctx     command.Context
		args    map[string]string
		wantReq any
		wantErr error
		// wantCode is the Connect code of an error that is not one of the registry's.
		wantCode connect.Code
		wantMsg  string
	}{
		{name: "the branch's, from the context", ctx: command.Context{ActiveWorktreePath: "/gh"}, args: map[string]string{"browser": "true"},
			wantReq: commandtest.OpenPullRequest{WorktreePath: "/gh"}},
		{name: "from a subdirectory", args: map[string]string{"browser": "true", "worktree": "/gh/cmd/x"},
			wantReq: commandtest.OpenPullRequest{WorktreePath: "/gh/cmd/x"}},
		{name: "a number, named as GitHub names it", args: map[string]string{"browser": "true", "repo": "acme/web", "number": "7"},
			wantReq: commandtest.OpenUrl{URL: "https://github.com/Acme/Web/pull/7"}},
		{name: "no remote", ctx: command.Context{ActiveWorktreePath: "/local"}, args: map[string]string{"browser": "true"},
			wantErr: command.ErrNotApplicable, wantMsg: "pr.open: not available in this context: repository has no remote"},
		{name: "not on GitHub", ctx: command.Context{ActiveWorktreePath: "/wt"}, args: map[string]string{"browser": "true"},
			wantErr: command.ErrNotApplicable, wantMsg: "pr.open: not available in this context: repository is not on GitHub"},
		{name: "not git", ctx: command.Context{ActiveWorktreePath: "/plain"}, args: map[string]string{"browser": "true"},
			wantErr: command.ErrNotApplicable, wantMsg: "pr.open: not available in this context: project is not a git repository"},
		{name: "a subdirectory not on GitHub", args: map[string]string{"browser": "true", "worktree": "/wt/sub"},
			wantErr: command.ErrNotApplicable, wantMsg: "pr.open: not available in this context: repository is not on GitHub"},
		{name: "in no project", args: map[string]string{"browser": "true", "worktree": "/elsewhere/sub"},
			wantCode: connect.CodeNotFound, wantMsg: "not_found: /elsewhere/sub is not inside a registered project: run it inside a project's worktree, or pass --worktree"},
		{name: "no worktree and no number", args: map[string]string{"browser": "true"}, wantErr: command.ErrInvalidArgs},
		{name: "a pane is for a tab", ctx: command.Context{ActiveWorktreePath: "/gh"}, args: map[string]string{"browser": "true", "pane": "p-1"},
			wantErr: command.ErrInvalidArgs},
		{name: "a tab needs a number", ctx: command.Context{ActiveWorktreePath: "/gh"}, wantErr: command.ErrInvalidArgs},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			reg, be := newPROpenRegistry(t)
			res, err := reg.Invoke(context.Background(), tt.ctx, "pr.open", tt.args)
			if tt.wantErr != nil || tt.wantCode != 0 {
				if tt.wantErr != nil && !errors.Is(err, tt.wantErr) || tt.wantCode != 0 && connect.CodeOf(err) != tt.wantCode || tt.wantMsg != "" && err.Error() != tt.wantMsg {
					t.Fatalf("err = %v, want %v %q", err, tt.wantErr, tt.wantMsg)
				}
				if n := len(be.Requests()); n != 0 {
					t.Errorf("%d backend requests, want none", n)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if reqs := be.Requests(); len(reqs) != 1 || !commandtest.Equal(reqs[0], tt.wantReq) {
				t.Errorf("requests = %v, want %v", reqs, tt.wantReq)
			}
			if out, ok := res.JSON.(pageapi.NavigationResult); !ok || out != (pageapi.NavigationResult{}) {
				t.Errorf("JSON = %+v, want one that opened no tab", res.JSON)
			}
		})
	}
}

// The row that a key or the palette runs is offered where the old command was available.
func TestPROpenBrowserRow(t *testing.T) {
	reg, _ := newPROpenRegistry(t)
	tests := []struct {
		ctx  command.Context
		want bool
	}{
		{command.Context{}, false},
		{command.Context{ActiveWorktreePath: "/gh"}, true},
		{command.Context{ActiveWorktreePath: "/gh/cmd/x"}, true},
		{command.Context{ActiveWorktreePath: "/wt"}, false},
		{command.Context{ActiveWorktreePath: "/local"}, false},
		{command.Context{ActiveWorktreePath: "/plain"}, false},
	}
	for _, tt := range tests {
		got := false
		for _, l := range reg.List(tt.ctx, false) {
			for _, c := range l.Calls {
				got = got || c.Call == "pr.open --browser" && c.Available
			}
		}
		if got != tt.want {
			t.Errorf("row offered in %+v = %v, want %v", tt.ctx, got, tt.want)
		}
	}
}
