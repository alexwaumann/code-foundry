package command_test

import (
	"context"
	"fmt"
	"slices"
	"testing"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// thread.checkouts prints the read thread.checkouts, one line per project and its
// workspace; the thread is --id, else the palette's active thread, else the one holding
// --cwd. It reads once, and its text and --json show that one answer.
func TestThreadCheckouts(t *testing.T) {
	list := func(n int) any {
		return pageapi.ThreadCheckoutList{
			Checkouts: []pageapi.ThreadCheckoutDetails{
				{ProjectID: "api", ProjectName: "api", Path: "/wt/api/feat-login", Missing: true, Git: true, Own: true, CreatedBranch: "feat/login"},
				{ProjectID: "cli", ProjectName: "cli", Path: "/wt/cli/feat-login", Git: true, Own: true, CreatedBranch: "feat/login", Moved: true,
					Worktree: &pageapi.Worktree{Path: "/wt/cli/feat-login", Head: "0badc0ffee"}},
				{ProjectID: "docs", ProjectName: "docs", Path: "/src/docs"},
				{ProjectID: "web", ProjectName: "web", Path: "/wt/web/feat-login", Primary: true, Instructions: "/wt/web/feat-login/CLAUDE.md", Git: true, Own: true,
					CreatedBranch: "feat/login", Moved: true, Worktree: &pageapi.Worktree{Path: "/wt/web/feat-login", Branch: fmt.Sprintf("feat/login-%d", n+1)}},
			},
			WorkspaceID: "w-1", WorkspaceName: "shop", Strays: []string{},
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
		name    string
		ctx     command.Context
		args    map[string]string
		wantReq []any // the call that finds the thread that holds cwd
	}{
		{name: "by id", args: map[string]string{"id": "s1"}},
		{name: "by cwd", args: map[string]string{"cwd": "/wt/web/feat-login/src"}, wantReq: []any{commandtest.ThreadCheckouts{Cwd: "/wt/web/feat-login/src"}}},
		{name: "the palette's thread", ctx: command.Context{ActiveThreadID: "s1", Window: true, ActiveView: "thread"}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			reg, b, _ := newLifecycleRegistry(t)
			b.CheckoutsResp = &command.ThreadCheckoutsResult{Thread: &v1.Thread{Id: "s1"}}
			data := changingData(reg, "thread.checkouts", list)
			res, err := reg.Invoke(context.Background(), tt.ctx, "thread.checkouts", tt.args)
			if err != nil {
				t.Fatal(err)
			}
			if res.Message != want {
				t.Errorf("message:\n%s\nwant:\n%s", res.Message, want)
			}
			readOnce(t, data, res, "feat/login-2")
			if got := data.Asked()[0].ArgsJSON; got != `{"id":"s1"}` {
				t.Errorf("read with %s", got)
			}
			if got := b.Requests(); !slices.EqualFunc(got, tt.wantReq, commandtest.Equal) {
				t.Errorf("requests = %v, want %v", got, tt.wantReq)
			}
		})
	}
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
