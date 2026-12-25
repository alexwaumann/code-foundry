package command_test

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// worktree.list --thread prints the read worktree.list, one line per project and its
// workspace. It reads once, and its text and --json show that one answer.
func TestWorktreeListOfThread(t *testing.T) {
	list := func(n int) any {
		own := func(o pageapi.WorktreeOfThread) *pageapi.WorktreeOfThread { return &o }
		return pageapi.WorktreeListResult{
			Items: []pageapi.Worktree{
				{Project: "api", Path: "/wt/api/feat-login", State: pageapi.WorktreeMissing, Thread: own(pageapi.WorktreeOfThread{Own: true, CreatedBranch: "feat/login"})},
				{Project: "cli", Path: "/wt/cli/feat-login", Head: "0badc0ffee", State: pageapi.WorktreeCurrent,
					Thread: own(pageapi.WorktreeOfThread{Own: true, CreatedBranch: "feat/login", Moved: true})},
				{Project: "docs", Path: "/src/docs", State: pageapi.WorktreeNotGit, Thread: own(pageapi.WorktreeOfThread{})},
				{Project: "web", Path: "/wt/web/feat-login", Branch: fmt.Sprintf("feat/login-%d", n+1), State: pageapi.WorktreeCurrent,
					Thread: own(pageapi.WorktreeOfThread{Primary: true, Instructions: "/wt/web/feat-login/CLAUDE.md", Own: true, CreatedBranch: "feat/login", Moved: true})},
			},
			Workspace: &pageapi.ThreadWorkspace{ID: "w-1", Name: "shop", Strays: []string{}},
		}
	}
	const want = "thread s1: worktrees made for branch feat/login\n" +
		"PROJECT  PATH                BRANCH                                          INSTRUCTIONS\n" +
		"api      /wt/api/feat-login  feat/login (missing)                            -\n" +
		"cli      /wt/cli/feat-login  (detached 0badc0f) (moved from feat/login)      -\n" +
		"docs     /src/docs           (folder)                                        -\n" +
		"web      /wt/web/feat-login  feat/login-2 (moved from feat/login) (current)  /wt/web/feat-login/CLAUDE.md\n" +
		"WORKSPACE shop  -"
	tests := []struct {
		name string
		ctx  command.Context
		args map[string]string
	}{
		{name: "by id", args: map[string]string{"thread": "s1"}},
		// The CLI gives a thread's own id as --thread (DefaultToThreadEnv), and its directory as --cwd.
		{name: "from the thread's own CLI", args: map[string]string{"thread": "s1", "cwd": "/wt/web/feat-login/src"}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			reg, _, _ := newLifecycleRegistry(t)
			data := changingData(reg, "worktree.list", list)
			res, err := reg.Invoke(context.Background(), tt.ctx, "worktree.list", tt.args)
			if err != nil {
				t.Fatal(err)
			}
			if res.Message != want {
				t.Errorf("message:\n%s\nwant:\n%s", res.Message, want)
			}
			readOnce(t, data, res, "feat/login-2")
			if got := data.Asked()[0].ArgsJSON; !strings.Contains(got, `"thread":"s1"`) {
				t.Errorf("read with %s", got)
			}
		})
	}
}

// A thread's own CLI sends its id only when nothing else narrows the list: who names a project or a
// checkout asks about that one (cmd/code-foundry TestCLIThreadEnvDefaultAndArgSources).
func TestWorktreeListThreadGivesWay(t *testing.T) {
	reg, _, _ := newLifecycleRegistry(t)
	c, ok := reg.Get("worktree.list")
	if !ok {
		t.Fatal("no worktree.list")
	}
	i := slices.IndexFunc(c.Args, func(a command.ArgSpec) bool { return a.Name == "thread" })
	if i < 0 || !c.Args[i].DefaultToThreadEnv || !slices.Equal(c.Args[i].ThreadEnvUnless, []string{"project", "worktree"}) {
		t.Fatalf("thread arg = %+v, want the thread env giving way to project and worktree", c.Args)
	}
}

// worktree.list without a thread is one line per checkout with what Git says of it.
func TestWorktreeList(t *testing.T) {
	reg, _, _ := newLifecycleRegistry(t)
	data := changingData(reg, "worktree.list", func(n int) any {
		return pageapi.WorktreeListResult{Items: []pageapi.Worktree{
			{Project: "p1", Path: "/src/app", Branch: "main", State: pageapi.WorktreeCurrent,
				Status: &pageapi.WorktreeStatus{Modified: 2, Upstream: &pageapi.WorktreeUpstream{Name: "origin/main", Behind: int32(n)}}},
			{Project: "p1", Path: "/wt/app-fix", Branch: "cf/fix", State: pageapi.WorktreeCurrent,
				Operations: []pageapi.GitOp{{Title: "Pull", State: pageapi.GitOpRunning}}},
		}}
	})
	res, err := reg.Invoke(context.Background(), command.Context{}, "worktree.list", map[string]string{"project": "p1", "cwd": "/wt/app-fix/sub"})
	if err != nil {
		t.Fatal(err)
	}
	const want = "PROJECT  PATH         BRANCH            STATUS\n" +
		"p1       /src/app     main              2 changed, 0 ahead, 1 behind origin/main\n" +
		"p1       /wt/app-fix  cf/fix (current)  Pull running"
	if res.Message != want {
		t.Errorf("message:\n%s\nwant:\n%s", res.Message, want)
	}
	readOnce(t, data, res, "cf/fix")
}

// thread.new's collision hints are warnings (stderr in the CLI), never a refusal.
func TestThreadNewHints(t *testing.T) {
	reg, b, _ := newLifecycleRegistry(t)
	b.Hints = []string{"web @ feat/x is also open in fix (s-2)"}
	res, err := reg.Invoke(context.Background(), command.Context{}, "thread.new", map[string]string{"project": "web"})
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(res.Warnings, b.Hints) {
		t.Errorf("warnings %q, want %q", res.Warnings, b.Hints)
	}
}
