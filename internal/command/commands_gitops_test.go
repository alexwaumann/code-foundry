package command_test

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
)

func newGitOpsRegistry(t *testing.T) (*command.Registry, *commandtest.GitOps) {
	t.Helper()
	reg := newRegistry()
	be := &commandtest.GitOps{}
	slugs := map[string]string{"/gh": "me/repo"}
	// A project without git has no remotes either, so LocalOnly reports it too.
	local := map[string]bool{"/local": true, "/plain": true}
	// Like the daemon's (gitops.Manager.ProjectFor), a path inside a worktree resolves to it.
	// "" for a path in no registered worktree.
	root := func(c command.Context) string {
		p := c.ActiveWorktreePath
		for _, r := range []string{"/gh", "/local", "/plain", "/wt", "/Users/me/src/x"} {
			if p == r || strings.HasPrefix(p, r+"/") {
				return r
			}
		}
		return ""
	}
	err := command.RegisterGitOps(reg, command.GitOpsDeps{
		Backend:    be,
		GitHubSlug: func(c command.Context) string { return slugs[root(c)] },
		LocalOnly:  func(c command.Context) bool { return local[root(c)] },
		NotGit:     func(c command.Context) bool { return root(c) == "/plain" },
		Outside:    func(c command.Context) bool { return c.ActiveWorktreePath != "" && root(c) == "" },
	})
	if err != nil {
		t.Fatal(err)
	}
	return reg, be
}

func TestGitOpsAvailability(t *testing.T) {
	reg, _ := newGitOpsRegistry(t)
	wt := command.Context{ActiveProjectID: "r", ActiveWorktreePath: "/wt"}
	gh := command.Context{ActiveProjectID: "r", ActiveWorktreePath: "/gh"}
	local := command.Context{ActiveProjectID: "l", ActiveWorktreePath: "/local"}
	plain := command.Context{ActiveProjectID: "p", ActiveWorktreePath: "/plain"}
	tests := []struct {
		cmd  string
		ctx  command.Context
		want bool
	}{
		{"git.fetch", command.Context{}, false},
		// A project alone is read again ("Refresh Project Status"), as in a worktree without a remote.
		{"git.fetch", command.Context{ActiveProjectID: "r"}, true},
		{"git.fetch", wt, true},
		{"git.pull", wt, true},
		{"git.push", wt, true},
		{"pr.create", wt, false}, // no GitHub slug
		{"pr.create", gh, true},
		{"url.open", command.Context{}, true},
		// A local-only repository: nothing that talks to a remote.
		{"git.fetch", local, true}, // its project is read again
		{"git.fetch", command.Context{ActiveWorktreePath: "/local"}, false},
		{"git.pull", local, false},
		{"git.push", local, false},
		{"pr.create", local, false},
		{"url.open", local, true},
		// A project without git: only the folder actions.
		{"git.fetch", plain, true}, // its project is read again
		{"git.pull", plain, false},
		{"pr.create", plain, false},
		// A subdirectory, as the CLI sends from its working directory, is its worktree.
		{"pr.create", command.Context{ActiveWorktreePath: "/gh/cmd/x"}, true},
		{"git.push", command.Context{ActiveWorktreePath: "/gh/cmd/x"}, true},
		{"pr.create", command.Context{ActiveWorktreePath: "/plain/sub"}, false},
		{"git.fetch", command.Context{ActiveWorktreePath: "/local/sub"}, false},
		// A directory in no registered project is available, for Run to refuse as a usage
		// mistake (TestGitOpsRefusesADirectoryOutsideProjects).
		{"git.push", command.Context{ActiveWorktreePath: "/elsewhere"}, true},
		{"pr.create", command.Context{ActiveWorktreePath: "/elsewhere/sub"}, true},
	}
	for _, tt := range tests {
		c, ok := reg.Get(tt.cmd)
		if !ok {
			t.Fatalf("%s not registered", tt.cmd)
		}
		if got := c.Available(tt.ctx); got != tt.want {
			t.Errorf("%s available in %+v = %v, want %v", tt.cmd, tt.ctx, got, tt.want)
		}
	}
}

// Without a LocalOnly dependency every worktree is assumed to have a remote.
func TestGitOpsAvailabilityWithoutLocalOnly(t *testing.T) {
	reg := newRegistry()
	if err := command.RegisterGitOps(reg, command.GitOpsDeps{Backend: &commandtest.GitOps{}}); err != nil {
		t.Fatal(err)
	}
	c, _ := reg.Get("git.push")
	if !c.Available(command.Context{ActiveWorktreePath: "/local"}) {
		t.Error("git.push unavailable with a nil LocalOnly")
	}
}

func TestGitOpsUnavailableSaysWhy(t *testing.T) {
	tests := []struct {
		cmd     string
		ctx     command.Context
		args    map[string]string
		wantMsg string
	}{
		{"git.fetch", command.Context{ActiveWorktreePath: "/local"}, nil, "git.fetch: not available in this context: repository has no remote"},
		{"git.pull", command.Context{}, map[string]string{"worktree": "/local"}, "git.pull: not available in this context: repository has no remote"},
		{"git.push", command.Context{ActiveWorktreePath: "/local"}, nil, "git.push: not available in this context: repository has no remote"},
		{"pr.create", command.Context{ActiveWorktreePath: "/local"}, nil, "pr.create: not available in this context: repository has no remote"},
		{"git.fetch", command.Context{Window: true, ActiveView: "pullrequests"}, nil, "git.fetch: not available in this context"},
		{"pr.create", command.Context{Window: true, ActiveView: "pullrequests"}, nil, "pr.create: not available in this context"},
		{"git.push", command.Context{ActiveWorktreePath: "/plain"}, nil, "git.push: not available in this context: project is not a git repository"},
		// From a subdirectory: the same reasons as from the worktree.
		{"pr.create", command.Context{}, map[string]string{"worktree": "/plain/sub"}, "pr.create: not available in this context: project is not a git repository"},
		{"git.push", command.Context{}, map[string]string{"worktree": "/plain/sub"}, "git.push: not available in this context: project is not a git repository"},
		{"pr.create", command.Context{}, map[string]string{"worktree": "/local/sub"}, "pr.create: not available in this context: repository has no remote"},
	}
	for _, tt := range tests {
		t.Run(tt.wantMsg, func(t *testing.T) {
			reg, be := newGitOpsRegistry(t)
			_, err := reg.Invoke(context.Background(), tt.ctx, tt.cmd, tt.args)
			if !errors.Is(err, command.ErrNotApplicable) || err.Error() != tt.wantMsg {
				t.Fatalf("err = %v, want %q", err, tt.wantMsg)
			}
			if n := len(be.Requests()); n != 0 {
				t.Errorf("%d backend requests, want none", n)
			}
		})
	}
}

// From a directory no registered project contains (the CLI's working directory), git.*
// and pr.* name it and say what to do, as a usage mistake (exit 2), and run nothing:
// before, the reason was "repository is not on GitHub", or git ran there.
func TestGitOpsRefusesADirectoryOutsideProjects(t *testing.T) {
	tests := []struct {
		cmd     string
		ctx     command.Context
		args    map[string]string
		wantMsg string
	}{
		{"pr.create", command.Context{}, map[string]string{"worktree": "/elsewhere"},
			"/elsewhere is not inside a registered project: run it inside a project's worktree, or pass --worktree"},
		{"git.push", command.Context{}, map[string]string{"worktree": "/elsewhere"},
			"/elsewhere is not inside a registered project: run it inside a project's worktree, or pass --worktree"},
		{"git.pull", command.Context{}, map[string]string{"worktree": "/elsewhere"},
			"/elsewhere is not inside a registered project: run it inside a project's worktree, or pass --worktree"},
		{"git.fetch", command.Context{ActiveWorktreePath: "/elsewhere"}, nil,
			"/elsewhere is not inside a registered project: run it inside a project's worktree, or pass --worktree"},
	}
	for _, tt := range tests {
		t.Run(tt.cmd, func(t *testing.T) {
			reg, be := newGitOpsRegistry(t)
			_, err := reg.Invoke(context.Background(), tt.ctx, tt.cmd, tt.args)
			// Not found, exit 1: the call is well formed, and no project has the folder.
			if ce, ok := errors.AsType[*connect.Error](err); !ok || ce.Code() != connect.CodeNotFound || ce.Message() != tt.wantMsg {
				t.Fatalf("err = %v, want not found %q", err, tt.wantMsg)
			}
			if n := len(be.Requests()); n != 0 {
				t.Errorf("%d backend requests, want none", n)
			}
		})
	}
}

func TestGitOpsCommands(t *testing.T) {
	t.Setenv("HOME", "/Users/me")
	wt := command.Context{ActiveProjectID: "r", ActiveWorktreePath: "/wt"}
	tests := []struct {
		name    string
		cmd     string
		ctx     command.Context
		args    map[string]string
		wantReq any
		wantErr error
	}{
		{name: "fetch from context", cmd: "git.fetch", ctx: wt, wantReq: commandtest.GitFetch{WorktreePath: "/wt"}},
		{name: "fetch with explicit worktree needs no context", cmd: "git.fetch", args: map[string]string{"worktree": "~/src/x"},
			wantReq: commandtest.GitFetch{WorktreePath: "/Users/me/src/x"}},
		// Neither a worktree nor a project: nothing to fetch here (the CLI gives its directory).
		{name: "fetch without worktree", cmd: "git.fetch", wantErr: command.ErrNotApplicable},
		{name: "pull ff-only", cmd: "git.pull", ctx: wt, wantReq: commandtest.GitPull{WorktreePath: "/wt"}},
		{name: "pull rebase", cmd: "git.pull", ctx: wt, args: map[string]string{"rebase": "true"}, wantReq: commandtest.GitPull{WorktreePath: "/wt", Rebase: true}},
		{name: "push", cmd: "git.push", ctx: wt, wantReq: commandtest.GitPush{WorktreePath: "/wt"}},
		{name: "push force", cmd: "git.push", ctx: wt, args: map[string]string{"force-with-lease": "1"}, wantReq: commandtest.GitPush{WorktreePath: "/wt", ForceWithLease: true}},
		{name: "push bad bool", cmd: "git.push", ctx: wt, args: map[string]string{"force-with-lease": "maybe"}, wantErr: command.ErrInvalidArgs},
		{name: "pr.create defaults", cmd: "pr.create", args: map[string]string{"worktree": "/gh"}, wantReq: command.CreatePullRequestParams{WorktreePath: "/gh"}},
		{name: "pr.create all args", cmd: "pr.create", ctx: command.Context{ActiveWorktreePath: "/gh"},
			args:    map[string]string{"title": "T", "body": "B", "draft": "true", "base": "dev"},
			wantReq: command.CreatePullRequestParams{WorktreePath: "/gh", Title: "T", Body: "B", Draft: true, Base: "dev"}},
		{name: "pr.create without slug", cmd: "pr.create", ctx: wt, wantErr: command.ErrNotApplicable},
		{name: "pr.create from a subdirectory", cmd: "pr.create", args: map[string]string{"worktree": "/gh/cmd/x"},
			wantReq: command.CreatePullRequestParams{WorktreePath: "/gh/cmd/x"}},
		{name: "open url", cmd: "url.open", args: map[string]string{"url": "https://x.test/a"}, wantReq: commandtest.OpenUrl{URL: "https://x.test/a"}},
		{name: "open url missing", cmd: "url.open", wantErr: command.ErrInvalidArgs},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			reg, be := newGitOpsRegistry(t)
			res, err := reg.Invoke(context.Background(), tt.ctx, tt.cmd, tt.args)
			if !errors.Is(err, tt.wantErr) {
				t.Fatalf("err = %v, want %v", err, tt.wantErr)
			}
			if err != nil {
				return
			}
			if res.Message != "ok" {
				t.Errorf("message = %q", res.Message)
			}
			reqs := be.Requests()
			if len(reqs) != 1 || !commandtest.Equal(reqs[0], tt.wantReq) {
				t.Errorf("requests = %v, want %v", reqs, tt.wantReq)
			}
		})
	}
}

// Every verb that acts on one worktree takes the CLI's working directory when no
// --worktree is given (an agent runs `pr create` inside its worktree), never the
// calling thread's worktree.
func TestGitOpsWorktreeDefaultsToCwd(t *testing.T) {
	reg, _ := newGitOpsRegistry(t)
	for _, name := range []string{"git.fetch", "git.pull", "git.push", "pr.create"} {
		t.Run(name, func(t *testing.T) {
			c, ok := reg.Get(name)
			if !ok {
				t.Fatalf("%s not registered", name)
			}
			i := slices.IndexFunc(c.Args, func(a command.ArgSpec) bool { return a.Name == "worktree" })
			if i < 0 {
				t.Fatalf("%s has no worktree arg", name)
			}
			if a := c.Args[i]; !a.DefaultToCwd || a.Context != command.ContextWorktree || a.DefaultToThreadEnv {
				t.Errorf("%s worktree arg = %+v, want the cwd default bound to the active worktree", name, a)
			}
		})
	}
}

func TestGitOpsResults(t *testing.T) {
	wt := command.Context{ActiveWorktreePath: "/gh"}
	t.Run("success with URL", func(t *testing.T) {
		reg, be := newGitOpsRegistry(t)
		be.Op = &v1.GitOp{Kind: v1.GitOpKind_GIT_OP_KIND_PR_CREATE, State: v1.GitOpState_GIT_OP_STATE_SUCCEEDED, Summary: "created pull request #4", Url: "https://github.com/me/repo/pull/4"}
		res, err := reg.Invoke(context.Background(), wt, "pr.create", nil)
		if err != nil {
			t.Fatal(err)
		}
		if res.Message != "created pull request #4: https://github.com/me/repo/pull/4" {
			t.Errorf("message = %q", res.Message)
		}
		if js, _ := res.EncodeJSON(); !strings.Contains(js, `"url":"https://github.com/me/repo/pull/4"`) {
			t.Errorf("json = %s", js)
		}
	})
	t.Run("failed op is an error carrying the op", func(t *testing.T) {
		reg, be := newGitOpsRegistry(t)
		be.Op = &v1.GitOp{Id: "op-9", Title: "Push feat", State: v1.GitOpState_GIT_OP_STATE_FAILED, Summary: "[rejected] feat -> feat (fetch first)",
			Output: "$ git push\n ! [rejected] feat -> feat (fetch first)\n(exit 1)\n"}
		_, err := reg.Invoke(context.Background(), wt, "git.push", nil)
		var ce *connect.Error
		if !errors.As(err, &ce) {
			t.Fatalf("err = %v, want a *connect.Error", err)
		}
		if !strings.HasPrefix(ce.Message(), "Push feat failed: [rejected] feat -> feat (fetch first)\n\n$ git push") {
			t.Errorf("message = %q", ce.Message())
		}
		if len(ce.Details()) != 1 {
			t.Fatalf("details = %v", ce.Details())
		}
		v, err := ce.Details()[0].Value()
		if op, ok := v.(*v1.GitOp); err != nil || !ok || op.GetId() != "op-9" {
			t.Errorf("detail = %v, %v", v, err)
		}
	})
	t.Run("request errors pass through", func(t *testing.T) {
		reg, be := newGitOpsRegistry(t)
		be.Err = connect.NewError(connect.CodeInvalidArgument, errors.New("not a directory"))
		_, err := reg.Invoke(context.Background(), wt, "git.fetch", nil)
		if connect.CodeOf(err) != connect.CodeInvalidArgument {
			t.Errorf("err = %v", err)
		}
	})
}

// Default chords: fetch, pull and push have none (their chords were freed for thread
// search; the palette and the CLI still run them).
func TestGitOpsKeybindings(t *testing.T) {
	reg, _ := newGitOpsRegistry(t)
	for name, want := range map[string][]string{
		"git.fetch": nil, "git.pull": nil, "git.push": nil,
	} {
		c, ok := reg.Get(name)
		if !ok {
			t.Fatalf("%s not registered", name)
		}
		if !slices.Equal(c.Keybindings, want) {
			t.Errorf("%s keybindings = %v, want %v", name, c.Keybindings, want)
		}
	}
}

// git.fetch --project fetches in the project's main checkout when it has a remote, then has its
// status read again, as the GUI's Refresh does; a fetch that failed still has
// it read again, and is the command's failure.
func TestGitFetchProject(t *testing.T) {
	projects := []*v1.Project{
		{Id: "r", Name: "app", Path: "/src/app", Git: true, Remotes: []string{"origin"}},
		{Id: "l", Name: "local", Path: "/src/local", Git: true},
		{Id: "p", Name: "plain", Path: "/src/plain"},
	}
	tests := []struct {
		name        string
		ctx         command.Context
		args        map[string]string
		fetchErr    error
		wantGit     []any
		wantRefresh string
		wantMsg     string
		wantErr     bool
	}{
		{name: "a remote", args: map[string]string{"project": "r"}, wantRefresh: "r", wantGit: []any{commandtest.GitFetch{WorktreePath: "/src/app"}},
			wantMsg: "ok; read the status of app again"},
		{name: "no remote", args: map[string]string{"project": "l"}, wantRefresh: "l", wantMsg: "read the status of local again"},
		{name: "no git", args: map[string]string{"project": "p"}, wantRefresh: "p", wantMsg: "read the status of plain again"},
		{name: "the row: the active project", ctx: command.Context{ActiveProjectID: "r"}, args: map[string]string{"project": "active"}, wantRefresh: "r",
			wantGit: []any{commandtest.GitFetch{WorktreePath: "/src/app"}}, wantMsg: "ok; read the status of app again"},
		{name: "a worktree without a remote: its project", ctx: command.Context{ActiveProjectID: "l", ActiveWorktreePath: "/src/local"},
			wantRefresh: "l", wantMsg: "read the status of local again"},
		{name: "a fetch that fails", args: map[string]string{"project": "r"}, fetchErr: errors.New("no network"), wantRefresh: "r",
			wantGit: []any{commandtest.GitFetch{WorktreePath: "/src/app"}}, wantErr: true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			reg := newRegistry()
			p := &commandtest.Project{Projects: projects}
			g := &commandtest.GitOps{Err: tt.fetchErr}
			if err := command.RegisterProject(reg, p, nil); err != nil {
				t.Fatal(err)
			}
			err := command.RegisterGitOps(reg, command.GitOpsDeps{Backend: g, Projects: p,
				LocalOnly: func(c command.Context) bool { return c.ActiveWorktreePath == "/src/local" }})
			if err != nil {
				t.Fatal(err)
			}
			res, err := reg.Invoke(context.Background(), tt.ctx, "git.fetch", tt.args)
			if (err != nil) != tt.wantErr {
				t.Fatalf("err = %v, want an error %v", err, tt.wantErr)
			}
			if !tt.wantErr && res.Message != tt.wantMsg {
				t.Errorf("message = %q, want %q", res.Message, tt.wantMsg)
			}
			if got := g.Requests(); !slices.EqualFunc(got, tt.wantGit, commandtest.Equal) {
				t.Errorf("git = %v, want %v", got, tt.wantGit)
			}
			if got := p.Requests(); !slices.ContainsFunc(got, func(r any) bool { return commandtest.Equal(r, commandtest.RefreshProject{ID: tt.wantRefresh}) }) {
				t.Errorf("project requests = %v, want a refresh of %s", got, tt.wantRefresh)
			}
		})
	}
}
