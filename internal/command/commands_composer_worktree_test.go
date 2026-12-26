package command_test

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	core "github.com/alexwaumann/code-foundry/internal/layout"
	layoutstore "github.com/alexwaumann/code-foundry/internal/store/layout"
	"github.com/alexwaumann/code-foundry/internal/store/layout/layouttest"
)

// composer.open --worktree picks a project's checkout for the composer, as its New thread here
// does: the checkout names the project, and one that is gone or another project's is refused by
// its path. The pick takes the place of the user's own only when the user chose it: a click in a
// page, or their window or CLI; a thread's call, even with --focus, does not.
func TestComposerOpenWorktree(t *testing.T) {
	dir, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	web, fix, api, notes := filepath.Join(dir, "web"), filepath.Join(dir, "web-fix"), filepath.Join(dir, "api"), filepath.Join(dir, "notes")
	for _, d := range []string{web, fix, api, notes} {
		if err := os.Mkdir(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	gone := filepath.Join(dir, "web-gone")
	projects := projectList{
		{Id: "pj-1", Name: "web", Path: web, Git: true, Worktrees: []*v1.Worktree{{Path: web, IsMain: true}, {Path: fix}, {Path: gone}}},
		{Id: "pj-2", Name: "api", Path: api, Git: true, Worktrees: []*v1.Worktree{{Path: api, IsMain: true}}},
		{Id: "pj-3", Name: "notes", Path: notes},
	}
	reg, store := newRegistry(), layouttest.New(nil)
	if err := command.RegisterLayout(reg, command.LayoutDeps{Layout: store, Thread: &commandtest.Thread{}, Projects: projects, Workspaces: workspaceList{{Id: "ws-1", Name: "Login"}}}); err != nil {
		t.Fatal(err)
	}
	reg.SetRefResolver(command.ProjectID, func(_ context.Context, _, ref string) (string, error) {
		if ref == "api" {
			return "pj-2", nil
		}
		return ref, nil
	})
	store.Put(seeded())
	fromPage := command.Context{Origin: command.OriginPage}
	fromOwnThread := command.Context{Origin: command.OriginCLI, Agent: true, CallerThreadID: "s-me0000000001", ActiveThreadID: "s-me0000000001"}
	for _, tt := range []struct {
		name   string
		uctx   command.Context
		args   map[string]string
		params map[string]string
	}{
		{"a click in a page", fromPage, map[string]string{"worktree": fix, "focus": "true"},
			map[string]string{"project": "pj-1", core.WorktreeParam: fix, core.WorktreeChosenParam: "true"}},
		{"a page without a click", fromPage, map[string]string{"worktree": fix},
			map[string]string{"project": "pj-1", core.WorktreeParam: fix}},
		{"the window", fromApp, map[string]string{"worktree": fix + "/"},
			map[string]string{"project": "pj-1", core.WorktreeParam: fix, core.WorktreeChosenParam: "true"}},
		{"the user's CLI, with its project", fromCLI, map[string]string{"worktree": fix, "project": "pj-1"},
			map[string]string{"project": "pj-1", core.WorktreeParam: fix, core.WorktreeChosenParam: "true"}},
		{"a thread that takes them there", fromOwnThread, map[string]string{"worktree": fix, "focus": "true"},
			map[string]string{"project": "pj-1", core.WorktreeParam: fix}},
		{"a folder without Git", fromPage, map[string]string{"worktree": notes, "focus": "true"},
			map[string]string{"project": "pj-3", core.WorktreeParam: notes, core.WorktreeChosenParam: "true"}},
	} {
		res, err := reg.Invoke(context.Background(), tt.uctx, "composer.open", tt.args)
		if err != nil {
			t.Fatalf("%s: %v", tt.name, err)
		}
		_, _, tb := store.Snapshot().State.FindTab(res.LayoutTab)
		if got := tb.Params; !equalParams(got, tt.params) {
			t.Errorf("%s: params %v, want %v", tt.name, got, tt.params)
		}
		// The window's call gets no message.
		if !tt.uctx.Window && !strings.Contains(res.Message, ", in "+tt.params[core.WorktreeParam]) {
			t.Errorf("%s: message %q", tt.name, res.Message)
		}
		// The window takes the pick and drops it, as a draft does.
		if _, err := store.Apply(context.Background(), &core.SetTabParams{Tab: tb.ID, Params: nil}, layoutstore.ApplyOptions{}); err != nil {
			t.Fatal(err)
		}
	}
	for _, tt := range []struct {
		args map[string]string
		code connect.Code
		want string
	}{
		{map[string]string{"worktree": api, "project": "pj-1"}, connect.CodeInvalidArgument, api + " is a checkout of project api, not of web"},
		{map[string]string{"worktree": gone}, connect.CodeFailedPrecondition, "the checkout " + gone + " of project web is gone"},
		{map[string]string{"worktree": filepath.Join(dir, "elsewhere")}, connect.CodeNotFound, "no project has a checkout at " + filepath.Join(dir, "elsewhere")},
		{map[string]string{"worktree": filepath.Join(fix, "src")}, connect.CodeNotFound, "no project has a checkout at"},
		{map[string]string{"worktree": fix, "workspace": "ws-1"}, connect.CodeInvalidArgument, "not with --workspace"},
		{map[string]string{"worktree": fix, "no-project": "true"}, connect.CodeInvalidArgument, "not with --no-project"},
	} {
		_, err := reg.Invoke(context.Background(), fromApp, "composer.open", tt.args)
		if code := connect.CodeOf(err); code != tt.code && !(tt.code == connect.CodeInvalidArgument && errors.Is(err, command.ErrInvalidArgs)) || err == nil || !strings.Contains(err.Error(), tt.want) {
			t.Errorf("%v: %v, want %s: %q", tt.args, err, tt.code, tt.want)
		}
	}
}

func equalParams(a, b map[string]string) bool {
	if len(a) != len(b) {
		return false
	}
	for k, v := range a {
		if b[k] != v {
			return false
		}
	}
	return true
}
