package command_test

import (
	"context"
	"errors"
	"slices"
	"testing"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/proto"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/internal/store/layout/layouttest"
)

func newLifecycleRegistry(t *testing.T) (*command.Registry, *commandtest.Thread, *commandtest.Emitter) {
	t.Helper()
	reg := command.NewRegistry()
	b := &commandtest.Thread{}
	e := &commandtest.Emitter{Delivered: 1, OpenWindows: 1}
	if err := command.RegisterThreadLifecycle(reg, b, e); err != nil {
		t.Fatal(err)
	}
	// The thread's own commands too: thread.edit and thread.unsubscribe took over lifecycle ones.
	if err := command.RegisterThread(reg, b); err != nil {
		t.Fatal(err)
	}
	return reg, b, e
}

func focusIntent(id string) *v1.UiIntent {
	return &v1.UiIntent{Intent: &v1.UiIntent_FocusThread_{FocusThread: &v1.UiIntent_FocusThread{ThreadId: id}}}
}

func explicitFocusIntent(id string) *v1.UiIntent {
	return &v1.UiIntent{Intent: &v1.UiIntent_FocusThread_{FocusThread: &v1.UiIntent_FocusThread{ThreadId: id, Explicit: true}}}
}

func TestThreadLifecycleCommands(t *testing.T) {
	t.Setenv("HOME", "/Users/me")
	auto := v1.PermissionMode_PERMISSION_MODE_AUTO
	disconnected := &v1.Thread{State: v1.ThreadState_THREAD_STATE_DISCONNECTED}
	tests := []struct {
		name       string
		cmd        string
		ctx        command.Context
		args       map[string]string
		current    *v1.Thread
		placement  *command.CreateThreadResult // Create's placement fields
		backendErr error
		wantErr    error
		wantCode   connect.Code
		wantMsg    string
		wantReqs   []any // backend requests in order
		wantIntent *v1.UiIntent
	}{
		{name: "new from worktree context", cmd: "thread.new", ctx: command.Context{ActiveWorktreePath: "/wt"},
			args:     map[string]string{"model": "claude-opus-5-5[1m]", "effort": "high"},
			wantMsg:  "created thread s1 in /wt",
			wantReqs: []any{command.CreateThreadParams{WorktreePath: "/wt", Model: "claude-opus-5-5[1m]", Effort: "high", PermissionMode: auto}}, wantIntent: focusIntent("s1")},
		{name: "new with explicit worktree and prompt", cmd: "thread.new",
			args:     map[string]string{"worktree": "~/src/app", "name": "fix-it", "prompt": "hello"},
			wantMsg:  "created thread fix-it (s1) in /Users/me/src/app",
			wantReqs: []any{command.CreateThreadParams{WorktreePath: "/Users/me/src/app", Name: "fix-it", InitialPrompt: "hello", PermissionMode: auto}}},
		{name: "new with the composer's prompt", cmd: "thread.new", ctx: command.Context{Window: true, ActiveView: "compose", ActiveWorktreePath: "/wt"},
			args:     map[string]string{"prompt": "/tdd go", "composer-prompt": "[/tdd](cf-skill://~/tdd) go"},
			wantMsg:  "created thread s1 in /wt",
			wantReqs: []any{command.CreateThreadParams{WorktreePath: "/wt", InitialPrompt: "/tdd go", ComposerPrompt: "[/tdd](cf-skill://~/tdd) go", PermissionMode: auto}}, wantIntent: focusIntent("s1")},
		{name: "new set up in the background, with the composer's draft", cmd: "thread.new", ctx: command.Context{Window: true, ActiveView: "compose", ActiveWorktreePath: "/wt"},
			args:     map[string]string{"prompt": "go", "background-setup": "true", "draft-json": `{"text":"go"}`},
			wantMsg:  "created thread s1; it is being set up",
			wantReqs: []any{command.CreateThreadParams{WorktreePath: "/wt", InitialPrompt: "go", PermissionMode: auto, BackgroundSetup: true, DraftJSON: `{"text":"go"}`}}, wantIntent: focusIntent("s1")},
		{name: "new refuses render (every thread is rendered)", cmd: "thread.new", ctx: command.Context{ActiveWorktreePath: "/wt"},
			args: map[string]string{"render": "rendered"}, wantErr: command.ErrInvalidArgs},
		{name: "new from project context", cmd: "thread.new", ctx: command.Context{ActiveProjectID: "r1"},
			wantReqs: []any{command.CreateThreadParams{ProjectID: "r1", PermissionMode: auto}}},
		{name: "new supervised", cmd: "thread.new", args: map[string]string{"project": "r1", "permission": "supervised"},
			wantReqs: []any{command.CreateThreadParams{ProjectID: "r1", PermissionMode: v1.PermissionMode_PERMISSION_MODE_SUPERVISED}}},
		{name: "new accept edits", cmd: "thread.new", args: map[string]string{"project": "r1", "permission": "accept-edits"},
			wantReqs: []any{command.CreateThreadParams{ProjectID: "r1", PermissionMode: v1.PermissionMode_PERMISSION_MODE_ACCEPT_EDITS}}},
		{name: "new refuses full access", cmd: "thread.new", args: map[string]string{"project": "r1", "permission": "bypassPermissions"}, wantErr: command.ErrInvalidArgs},
		// Retired values: a saved one reads as its replacement, an arg is refused like any unknown one.
		{name: "new refuses a retired model", cmd: "thread.new", args: map[string]string{"project": "r1", "model": "claude-4.5-haiku[1m]"}, wantErr: command.ErrInvalidArgs},
		{name: "new refuses a retired effort", cmd: "thread.new", args: map[string]string{"project": "r1", "effort": "max"}, wantErr: command.ErrInvalidArgs},
		{name: "new worktree with base and attachments", cmd: "thread.new", ctx: command.Context{ActiveProjectID: "r1"},
			args:    map[string]string{"new-worktree": "true", "base": "origin/dev", "prompt": "look", "attachments": "/a/1, the first.png\n/a/2.png"},
			wantMsg: "created thread s1 in /worktrees/s1 (new worktree from origin/dev)",
			wantReqs: []any{command.CreateThreadParams{ProjectID: "r1", InitialPrompt: "look", PermissionMode: auto,
				NewWorktree: &v1.NewWorktree{BaseRef: "origin/dev"}, Attachments: []string{"/staged/a/1, the first.png", "/staged/a/2.png"}}}},
		{name: "new worktree with default base", cmd: "thread.new", args: map[string]string{"project": "r1", "new-worktree": "true"},
			wantReqs: []any{command.CreateThreadParams{ProjectID: "r1", PermissionMode: auto, NewWorktree: &v1.NewWorktree{}}}},
		{name: "base needs new worktree", cmd: "thread.new", args: map[string]string{"project": "r1", "base": "main"}, wantErr: command.ErrInvalidArgs},
		// --base-from-origin overrides projects.base_from_origin for this worktree; unset
		// leaves the field nil so the setting decides.
		{name: "new worktree from a local branch, not origin's", cmd: "thread.new",
			args: map[string]string{"project": "r1", "new-worktree": "true", "base": "feat/lead", "base-from-origin": "no"},
			wantReqs: []any{command.CreateThreadParams{ProjectID: "r1", PermissionMode: auto,
				NewWorktree: &v1.NewWorktree{BaseRef: "feat/lead", BaseFromOrigin: new(false)}}}},
		{name: "new worktree from origin's copy", cmd: "thread.new",
			args: map[string]string{"project": "r1", "new-worktree": "true", "base": "main", "base-from-origin": "yes"},
			wantReqs: []any{command.CreateThreadParams{ProjectID: "r1", PermissionMode: auto,
				NewWorktree: &v1.NewWorktree{BaseRef: "main", BaseFromOrigin: new(true)}}}},
		{name: "new worktrees in several projects from local branches", cmd: "thread.new",
			args: map[string]string{"new-worktree": "true", "projects": "web,api", "base-from-origin": "no"},
			wantReqs: []any{command.CreateThreadParams{PermissionMode: auto, ProjectIDs: []string{"web", "api"},
				NewWorktree: &v1.NewWorktree{BaseFromOrigin: new(false)}}}},
		{name: "base-from-origin needs new worktree", cmd: "thread.new", args: map[string]string{"project": "r1", "base-from-origin": "no"}, wantErr: command.ErrInvalidArgs},
		{name: "base-from-origin takes yes or no", cmd: "thread.new",
			args: map[string]string{"project": "r1", "new-worktree": "true", "base-from-origin": "true"}, wantErr: command.ErrInvalidArgs},
		{name: "no project refuses base-from-origin", cmd: "thread.new", args: map[string]string{"no-project": "true", "base-from-origin": "yes"}, wantErr: command.ErrInvalidArgs},
		{name: "new worktree with a branch", cmd: "thread.new", args: map[string]string{"project": "r1", "new-worktree": "true", "branch": "feat/x"},
			wantReqs: []any{command.CreateThreadParams{ProjectID: "r1", PermissionMode: auto, NewWorktree: &v1.NewWorktree{Branch: "feat/x"}}}},
		{name: "branch needs new worktree", cmd: "thread.new", args: map[string]string{"project": "r1", "branch": "x"}, wantErr: command.ErrInvalidArgs},
		{name: "new worktrees in several projects with a branch slug", cmd: "thread.new", args: map[string]string{"new-worktree": "true", "projects": "web,api", "branch": "add-filter"},
			wantReqs: []any{command.CreateThreadParams{PermissionMode: auto, ProjectIDs: []string{"web", "api"}, NewWorktree: &v1.NewWorktree{Branch: "add-filter"}}}},
		{name: "new unavailable in the GUI without a project or worktree", cmd: "thread.new", ctx: command.Context{Window: true, ActiveView: "pullrequests"}, wantErr: command.ErrUnavailable},
		{name: "new from the CLI needs a target", cmd: "thread.new", wantErr: command.ErrInvalidArgs},
		// From a thread (its CLI, or a page it shows) with no placement: where that thread runs.
		{name: "new from a thread runs where it does, like it", cmd: "thread.new", ctx: command.Context{ActiveThreadID: "s5"},
			args: map[string]string{"prompt": "go"}, current: &v1.Thread{ProjectId: "r1", WorktreePath: "/wt/r1"},
			wantReqs: []any{commandtest.GetThread{ID: "s5"},
				command.CreateThreadParams{LikeThreadID: "s5", InitialPrompt: "go", PermissionMode: auto}},
			wantIntent: focusIntent("s1")},
		{name: "new from a workspace thread is like it (its workspace too)", cmd: "thread.new", ctx: command.Context{ActiveThreadID: "s5"},
			current: &v1.Thread{ProjectId: "api", WorktreePath: "/wt/api", WorkspaceId: "w-1"},
			wantReqs: []any{commandtest.GetThread{ID: "s5"},
				command.CreateThreadParams{LikeThreadID: "s5", PermissionMode: auto}}},
		{name: "new from a no-project thread has no project", cmd: "thread.new", ctx: command.Context{ActiveThreadID: "s5"},
			current:  &v1.Thread{WorktreePath: "/Users/me"},
			wantReqs: []any{commandtest.GetThread{ID: "s5"}, command.CreateThreadParams{NoProject: true, PermissionMode: auto}}},
		{name: "new from a no-project thread refuses a new worktree", cmd: "thread.new", ctx: command.Context{ActiveThreadID: "s5"},
			args: map[string]string{"new-worktree": "true"}, current: &v1.Thread{WorktreePath: "/Users/me"}, wantErr: command.ErrInvalidArgs},
		{name: "new from a thread with a project names it", cmd: "thread.new", ctx: command.Context{ActiveThreadID: "s5"},
			args: map[string]string{"project": "r2"}, current: &v1.Thread{ProjectId: "r1", WorktreePath: "/wt/r1"},
			wantReqs: []any{command.CreateThreadParams{ProjectID: "r2", PermissionMode: auto}}},
		{name: "new in a workspace", cmd: "thread.new", args: map[string]string{"workspace": "login", "project": "api"},
			wantMsg:  "created thread s1 in  (workspace login)",
			wantReqs: []any{command.CreateThreadParams{WorkspaceID: "login", ProjectID: "api", PermissionMode: auto}}},
		{name: "new worktrees with the workspace's folder as the primary: no base", cmd: "thread.new",
			args:      map[string]string{"workspace": "login", "project": "workspace", "new-worktree": "true", "branch": "feat/x"},
			placement: &command.CreateThreadResult{}, // the daemon makes no worktree for a folder primary
			wantMsg:   "created thread s1 in /worktrees/s1 (workspace login) (worktrees on feat/x)",
			wantReqs: []any{command.CreateThreadParams{WorkspaceID: "login", ProjectID: "workspace", PermissionMode: auto,
				NewWorktree: &v1.NewWorktree{Branch: "feat/x"}}}},
		{name: "new worktrees in several projects", cmd: "thread.new",
			args:    map[string]string{"new-worktree": "true", "projects": "web, api", "base": "origin/dev", "prompt": "fix login"},
			wantMsg: "created thread s1 in /worktrees/s1 (2 projects: api, web; worktree list lists them) (new worktree from origin/dev)",
			wantReqs: []any{command.CreateThreadParams{InitialPrompt: "fix login", PermissionMode: auto, ProjectIDs: []string{"web", "api"},
				NewWorktree: &v1.NewWorktree{BaseRef: "origin/dev"}}}},
		{name: "several projects in their checkouts", cmd: "thread.new", args: map[string]string{"projects": "web,api", "project": "api"},
			wantMsg:  "created thread s1 in  (2 projects: api, web; worktree list lists them)",
			wantReqs: []any{command.CreateThreadParams{PermissionMode: auto, ProjectID: "api", ProjectIDs: []string{"web", "api"}}}},
		{name: "like another thread, on a new branch", cmd: "thread.new", args: map[string]string{"like": "s-0", "new-branch": "true"},
			wantReqs: []any{command.CreateThreadParams{PermissionMode: auto, LikeThreadID: "s-0", NewBranch: true, NewWorktree: &v1.NewWorktree{}}}},
		{name: "new-worktree=false is checkout mode", cmd: "thread.new", args: map[string]string{"project": "web", "new-worktree": "false"},
			wantReqs: []any{command.CreateThreadParams{PermissionMode: auto, ProjectID: "web", CheckoutMode: true}}},
		{name: "new-branch refuses new-worktree=false", cmd: "thread.new", args: map[string]string{"like": "s-0", "new-branch": "true", "new-worktree": "false"}, wantErr: command.ErrInvalidArgs},
		{name: "workspace with projects", cmd: "thread.new", args: map[string]string{"workspace": "login", "projects": "web"},
			wantReqs: []any{command.CreateThreadParams{WorkspaceID: "login", ProjectIDs: []string{"web"}, PermissionMode: auto}}},
		{name: "workspace in new worktrees", cmd: "thread.new", args: map[string]string{"workspace": "login", "new-worktree": "true"},
			wantReqs: []any{command.CreateThreadParams{WorkspaceID: "login", NewWorktree: &v1.NewWorktree{}, PermissionMode: auto}}},
		{name: "new without a project", cmd: "thread.new", args: map[string]string{"no-project": "true", "model": "claude-haiku-5-5[1m]", "prompt": "hi"},
			wantMsg:  "created thread s1 in /home (no project)",
			wantReqs: []any{command.CreateThreadParams{NoProject: true, Model: "claude-haiku-5-5[1m]", InitialPrompt: "hi", PermissionMode: auto}}, wantIntent: focusIntent("s1")},
		{name: "new without a project from the composer", cmd: "thread.new", ctx: command.Context{Window: true, ActiveView: "compose"},
			args:     map[string]string{"no-project": "true"},
			wantReqs: []any{command.CreateThreadParams{NoProject: true, PermissionMode: auto}}},
		{name: "new from the composer still needs a target", cmd: "thread.new", ctx: command.Context{Window: true, ActiveView: "compose"}, wantErr: command.ErrInvalidArgs},
		{name: "no project refuses project", cmd: "thread.new", args: map[string]string{"no-project": "true", "project": "r1"}, wantErr: command.ErrInvalidArgs},
		{name: "no project refuses a project from context", cmd: "thread.new", ctx: command.Context{ActiveProjectID: "r1"},
			args: map[string]string{"no-project": "true"}, wantErr: command.ErrInvalidArgs},
		{name: "no project refuses worktree", cmd: "thread.new", args: map[string]string{"no-project": "true", "worktree": "/wt"}, wantErr: command.ErrInvalidArgs},
		{name: "no project refuses workspace", cmd: "thread.new", args: map[string]string{"no-project": "true", "workspace": "login"}, wantErr: command.ErrInvalidArgs},
		{name: "no project refuses projects", cmd: "thread.new", args: map[string]string{"no-project": "true", "new-worktree": "true", "projects": "web,api"}, wantErr: command.ErrInvalidArgs},
		{name: "no project refuses new worktree", cmd: "thread.new", args: map[string]string{"no-project": "true", "new-worktree": "true"}, wantErr: command.ErrInvalidArgs},
		{name: "no project refuses base", cmd: "thread.new", args: map[string]string{"no-project": "true", "base": "main"}, wantErr: command.ErrInvalidArgs},
		{name: "no project refuses branch", cmd: "thread.new", args: map[string]string{"no-project": "true", "branch": "x"}, wantErr: command.ErrInvalidArgs},
		{name: "no project false still needs a target", cmd: "thread.new", args: map[string]string{"no-project": "false"}, wantErr: command.ErrInvalidArgs},
		{name: "new bad effort", cmd: "thread.new", args: map[string]string{"worktree": "/wt", "effort": "huge"}, wantErr: command.ErrInvalidArgs},
		{name: "new bad model", cmd: "thread.new", args: map[string]string{"worktree": "/wt", "model": "gpt"}, wantErr: command.ErrInvalidArgs},
		{name: "new pinned model", cmd: "thread.new", args: map[string]string{"worktree": "/wt", "model": "claude-opus-5-5[1m]"},
			wantMsg:  "created thread s1 in /wt",
			wantReqs: []any{command.CreateThreadParams{WorktreePath: "/wt", Model: "claude-opus-5-5[1m]", PermissionMode: auto}}, wantIntent: focusIntent("s1")},
		{name: "new model outside the registry", cmd: "thread.new", args: map[string]string{"worktree": "/wt", "model": "claude-opus-5-5"}, wantErr: command.ErrInvalidArgs},
		// Gone: a message starts a thread, the daemon stops idle ones.
		{name: "no reconnect", cmd: "thread.reconnect", args: map[string]string{"id": "s5"}, current: disconnected, wantErr: command.ErrUnknownCommand},
		{name: "rename", cmd: "thread.rename", ctx: command.Context{ActiveThreadID: "s5"}, args: map[string]string{"name": "new"},
			wantMsg: "renamed thread new (s5)", wantReqs: []any{commandtest.RenameThread{ID: "s5", Name: "new"}}},
		{name: "rename needs a name", cmd: "thread.rename", ctx: command.Context{ActiveThreadID: "s5"}, wantErr: command.ErrInvalidArgs},
		{name: "regenerate name", cmd: "thread.rename", ctx: command.Context{ActiveThreadID: "s5"}, args: map[string]string{"auto": "true"},
			wantMsg: "renamed thread Regenerated name (s5)", wantReqs: []any{commandtest.RegenerateName{ID: "s5"}}},
		{name: "regenerate name of another thread", cmd: "thread.rename", args: map[string]string{"thread": "s7", "auto": "true"},
			wantMsg: "renamed thread Regenerated name (s7)", wantReqs: []any{commandtest.RegenerateName{ID: "s7"}}},
		{name: "a name and auto", cmd: "thread.rename", ctx: command.Context{ActiveThreadID: "s5"}, args: map[string]string{"name": "x", "auto": "true"}, wantErr: command.ErrInvalidArgs},
		{name: "regenerate name unavailable without a thread", cmd: "thread.rename", ctx: command.Context{Window: true, ActiveView: "pullrequests"}, args: map[string]string{"auto": "true"}, wantErr: command.ErrUnavailable},
		{name: "fork", cmd: "thread.fork", ctx: command.Context{ActiveThreadID: "s5"},
			wantMsg: "forked s5 into s2", wantReqs: []any{commandtest.ForkThread{ID: "s5"}}, wantIntent: focusIntent("s2")},
		{name: "fork from a turn", cmd: "thread.fork", ctx: command.Context{ActiveThreadID: "s5"}, args: map[string]string{"at": "turn-abc", "name": "retry"},
			wantMsg: "forked s5 into retry (s2)", wantReqs: []any{commandtest.ForkThread{ID: "s5", Name: "retry", At: "turn-abc"}}, wantIntent: focusIntent("s2")},
		{name: "remove", cmd: "thread.remove", args: map[string]string{"thread": "s5"},
			wantMsg: "removed thread s5", wantReqs: []any{commandtest.RemoveThread{ID: "s5"}}},
		// thread.move of a thread with a project: to another of its checkouts.
		{name: "run in queues a move", cmd: "thread.move", ctx: command.Context{ActiveThreadID: "s5"}, args: map[string]string{"project": "api"},
			current:  &v1.Thread{ProjectId: "web", ProjectIds: []string{"api", "web"}},
			wantMsg:  "thread s5 moves to /worktrees/api once it is idle",
			wantReqs: []any{commandtest.GetThread{ID: "s5"}, commandtest.RunInThread{ID: "s5", ProjectID: "api"}}},
		{name: "run in a disconnected thread moves it", cmd: "thread.move", args: map[string]string{"thread": "s5", "worktree": "/wt/api"},
			current: &v1.Thread{State: v1.ThreadState_THREAD_STATE_DISCONNECTED, WorkspaceId: "w-1", Name: "drv"},
			wantMsg: "thread drv (s5) runs in /wt/api", wantReqs: []any{commandtest.GetThread{ID: "s5"}, commandtest.RunInThread{ID: "s5", WorktreePath: "/wt/api"}}},
		{name: "run in needs a member", cmd: "thread.move", args: map[string]string{"thread": "s5"}, current: &v1.Thread{ProjectId: "web"}, wantErr: command.ErrInvalidArgs},
		{name: "run in takes no new worktree", cmd: "thread.move", args: map[string]string{"thread": "s5", "project": "api", "new-worktree": "true"},
			current: &v1.Thread{ProjectId: "web"}, wantErr: command.ErrInvalidArgs},
		{name: "run in unavailable without a thread", cmd: "thread.move", ctx: command.Context{Window: true, ActiveView: "pullrequests"}, args: map[string]string{"project": "api"}, wantErr: command.ErrUnavailable},
		{name: "run in from the GUI for a workspace thread", cmd: "thread.move",
			ctx: command.Context{ActiveThreadID: "s5", Window: true, ActiveView: "thread", ActiveWorkspaceID: "w-1"}, args: map[string]string{"project": "api"},
			current:  &v1.Thread{ProjectId: "web", ProjectIds: []string{"web"}, WorkspaceId: "w-1"},
			wantReqs: []any{commandtest.GetThread{ID: "s5"}, commandtest.RunInThread{ID: "s5", ProjectID: "api"}}},
		{name: "run in from the GUI: two projects", cmd: "thread.move",
			ctx: command.Context{ActiveThreadID: "s5", Window: true, ActiveView: "thread"}, args: map[string]string{"project": "api"},
			current:  &v1.Thread{ProjectId: "web", ProjectIds: []string{"api", "web"}},
			wantReqs: []any{commandtest.GetThread{ID: "s5"}, commandtest.RunInThread{ID: "s5", ProjectID: "api"}}},
		// From a thread's CLI the pin names the thread that asks: the daemon refuses it on a
		// snoozed or archived thread that thread did not create.
		{name: "pin from a thread's CLI", cmd: "thread.pin", ctx: command.Context{ActiveThreadID: "s5"}, args: map[string]string{"pinned": "true"},
			current:  &v1.Thread{Pinned: true},
			wantMsg:  "pinned thread s5",
			wantReqs: []any{commandtest.PinThread{ID: "s5", Pinned: true, ByThreadID: "s5"}}},
		{name: "pin from the app is the user's", cmd: "thread.pin", ctx: command.Context{ActiveThreadID: "s5", Window: true, ActiveView: "thread"}, args: map[string]string{"pinned": "true"},
			current:  &v1.Thread{Pinned: true},
			wantMsg:  "pinned thread s5",
			wantReqs: []any{commandtest.PinThread{ID: "s5", Pinned: true}}},
		{name: "pin without pinned pins", cmd: "thread.pin", args: map[string]string{"thread": "s5"},
			current:  &v1.Thread{Pinned: true},
			wantMsg:  "pinned thread s5",
			wantReqs: []any{commandtest.PinThread{ID: "s5", Pinned: true}}},
		// The summary says what placement did with the primary (fuzz finding A7).
		{name: "like: a worktree another thread has", cmd: "thread.new", args: map[string]string{"like": "s-0", "project": "web", "worktree": "/wt/web"},
			placement: &command.CreateThreadResult{ExistingWorktree: true, SharedWith: "race-a (s-0)"},
			wantMsg:   "created thread s1 in /wt/web (worktree /wt/web, shared with race-a (s-0))"},
		{name: "a new worktree of a branch origin has", cmd: "thread.new", args: map[string]string{"project": "api", "new-worktree": "true", "branch": "feat/ro"},
			placement: &command.CreateThreadResult{MadeWorktree: true},
			wantMsg:   "created thread s1 in /worktrees/s1 (new worktree on existing branch feat/ro)"},
		{name: "like: a worktree nobody else has", cmd: "thread.new", args: map[string]string{"like": "s-0", "project": "web", "worktree": "/wt/web"},
			placement: &command.CreateThreadResult{ExistingWorktree: true}, wantMsg: "created thread s1 in /wt/web (existing worktree)"},
		{name: "like narrowed to a folder: no worktrees", cmd: "thread.new", args: map[string]string{"like": "s-0", "projects": "notes"},
			placement: &command.CreateThreadResult{WorktreeModeDropped: true},
			wantMsg:   "created thread s1 in  (no worktrees: none of its projects has git, so it runs in their folders)"},
		{name: "like a thread without a project", cmd: "thread.new", args: map[string]string{"like": "s-0"}, wantMsg: "created thread s1 in  (no project)"},
		{name: "projects: a path ref after a comma is expanded", cmd: "thread.new", args: map[string]string{"projects": "web,~/src/api"},
			wantReqs: []any{command.CreateThreadParams{PermissionMode: auto, ProjectIDs: []string{"web", "/Users/me/src/api"}}}},
		// --created-by= opts out of the thread this runs in, its placement too (fuzz finding A8).
		{name: "created-by empty opts out of the caller's placement", cmd: "thread.new", ctx: command.Context{ActiveThreadID: "s5"},
			args: map[string]string{"created-by": ""}, current: &v1.Thread{ProjectId: "r1", WorktreePath: "/wt/r1"},
			wantErr: command.ErrInvalidArgs, wantReqs: []any{}},
		{name: "created-by empty with a project", cmd: "thread.new", ctx: command.Context{ActiveThreadID: "s5"},
			args:     map[string]string{"created-by": "", "project": "r1"},
			wantReqs: []any{command.CreateThreadParams{ProjectID: "r1", PermissionMode: auto}}},
		// The thread whose own call it is starts the thread, whatever created-by says: a sandboxed
		// one's is sandboxed (internal/store/thread private.go). The user's window is no thread.
		{name: "a thread's own call starts it", cmd: "thread.new", ctx: command.Context{Agent: true, Thread: "s5"},
			args: map[string]string{"created-by": "", "project": "r1"},
			// Its own permission mode first, which a looser one asks against (asks_thread.go).
			wantReqs: []any{commandtest.GetThread{ID: "s5"}, command.CreateThreadParams{ProjectID: "r1", PermissionMode: auto, StartedBy: "s5"}}},
		{name: "so does its page's", cmd: "thread.new", ctx: command.Context{ActiveThreadID: "s5", Origin: command.OriginPage},
			args:     map[string]string{"created-by": "", "project": "r1"},
			wantReqs: []any{command.CreateThreadParams{ProjectID: "r1", PermissionMode: auto, StartedBy: "s5"}}},
		{name: "the window's is the user's", cmd: "thread.new", ctx: command.Context{ActiveThreadID: "s5", Window: true, ActiveView: "thread"},
			args:     map[string]string{"created-by": "", "project": "r1"},
			wantReqs: []any{command.CreateThreadParams{ProjectID: "r1", PermissionMode: auto}}},
		{name: "pin explicit", cmd: "thread.pin", args: map[string]string{"thread": "s5", "pinned": "true"}, current: &v1.Thread{Pinned: true},
			wantMsg: "pinned thread s5", wantReqs: []any{commandtest.PinThread{ID: "s5", Pinned: true}}},
		{name: "unpin explicit", cmd: "thread.pin", args: map[string]string{"thread": "s5", "pinned": "false"},
			wantMsg: "unpinned thread s5", wantReqs: []any{commandtest.PinThread{ID: "s5"}}},
		{name: "pin unavailable without a thread", cmd: "thread.pin", ctx: command.Context{Window: true, ActiveView: "pullrequests"}, wantErr: command.ErrUnavailable},
		{name: "pin from the CLI without a thread", cmd: "thread.pin", wantErr: command.ErrInvalidArgs},
		{name: "backend error passes through", cmd: "thread.remove", args: map[string]string{"thread": "s5"},
			backendErr: connect.NewError(connect.CodeNotFound, errors.New("nope")), wantCode: connect.CodeNotFound},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			reg, b, e := newLifecycleRegistry(t)
			b.Current, b.Err = tt.current, tt.backendErr
			b.Placement = tt.placement
			res, err := reg.Invoke(context.Background(), tt.ctx, tt.cmd, tt.args, command.Confirmed(true))
			switch {
			case tt.wantCode != 0:
				if connect.CodeOf(err) != tt.wantCode {
					t.Fatalf("err = %v, want code %v", err, tt.wantCode)
				}
			case !errors.Is(err, tt.wantErr):
				t.Fatalf("err = %v, want %v", err, tt.wantErr)
			}
			if tt.wantMsg != "" && res.Message != tt.wantMsg {
				t.Errorf("message = %q, want %q", res.Message, tt.wantMsg)
			}
			if tt.wantReqs != nil {
				got := b.Requests()
				if !slices.EqualFunc(got, tt.wantReqs, commandtest.Equal) {
					t.Errorf("requests = %v, want %v", got, tt.wantReqs)
				}
			}
			if tt.wantIntent != nil {
				in := e.Intents()
				if len(in) != 1 || !proto.Equal(in[0], tt.wantIntent) {
					t.Errorf("intents = %v, want %v", in, tt.wantIntent)
				}
			}
		})
	}
}

// Which thread-starting calls move the windows: the user's own creation does; a thread
// another thread created (created-by) never does, --focus or not; focus=false (what a
// page's bridge sends unless the page asks) does not. thread.open --focus does, explicitly
// (TestThreadOpenFocusUnknown).
func TestThreadCreatedFocus(t *testing.T) {
	for _, tt := range []struct {
		name string
		cmd  string
		ctx  command.Context
		args map[string]string
		want *v1.UiIntent // nil: no intent at all
	}{
		{"the user's new thread", "thread.new", command.Context{ActiveWorktreePath: "/wt"}, nil, focusIntent("s1")},
		{"the user's new thread from the CLI", "thread.new", command.Context{}, map[string]string{"project": "r1"}, focusIntent("s1")},
		{"a child (created-by)", "thread.new", command.Context{ActiveThreadID: "s5"}, map[string]string{"project": "r1", "created-by": "s5"}, nil},
		{"a child placed like its creator", "thread.new", command.Context{ActiveThreadID: "s5"}, map[string]string{"created-by": "s5"}, nil},
		{"a child with --focus: still none (thread open --focus asks)", "thread.new", command.Context{}, map[string]string{"project": "r1", "created-by": "s5", "focus": "true"}, nil},
		{"focus=false", "thread.new", command.Context{ActiveThreadID: "s5"}, map[string]string{"project": "r1", "focus": "false"}, nil},
		{"a fork", "thread.fork", command.Context{ActiveThreadID: "s5"}, nil, focusIntent("s2")},
		{"a fork with focus=false", "thread.fork", command.Context{ActiveThreadID: "s5"}, map[string]string{"focus": "false"}, nil},
	} {
		t.Run(tt.name, func(t *testing.T) {
			reg, b, e := newLifecycleRegistry(t)
			b.Current = &v1.Thread{ProjectId: "r1", WorktreePath: "/wt/r1"}
			if _, err := reg.Invoke(context.Background(), tt.ctx, tt.cmd, tt.args); err != nil {
				t.Fatal(err)
			}
			in := e.Intents()
			switch {
			case tt.want == nil && len(in) != 0:
				t.Errorf("intents = %v, want none", in)
			case tt.want != nil && (len(in) != 1 || !proto.Equal(in[0], tt.want)):
				t.Errorf("intents = %v, want %v", in, tt.want)
			}
		})
	}
}

// thread.open --focus looks the thread up first: a short or
// mistyped id (which resolution passes through) is not found, and no window is moved. A
// known one is shown explicitly, so the window selects even a hidden child.
func TestThreadOpenFocusUnknown(t *testing.T) {
	reg, b := newBulkRegistry(t, idle("s-aaaa11112222", "one"))
	// The store's answer for an id it does not have (the fake makes up any other).
	gone := connect.NewError(connect.CodeNotFound, errors.New("no such thread"))
	b.GetErrs = map[string]error{"x": gone, "s-ffff00000000": gone, "1111": gone}
	emit := &commandtest.Emitter{Delivered: 1, OpenWindows: 1}
	store := layouttest.New(nil)
	store.Put(seeded())
	if err := command.RegisterLayout(reg, command.LayoutDeps{Layout: store, Thread: b, Emitter: emit}); err != nil {
		t.Fatal(err)
	}
	for _, tt := range []struct {
		id       string
		wantCode connect.Code
	}{{"x", connect.CodeNotFound}, {"s-ffff00000000", connect.CodeNotFound}, {"1111", connect.CodeNotFound}, {"2222", 0}} {
		before := len(emit.Intents())
		_, err := reg.Invoke(context.Background(), command.Context{}, "thread.open", map[string]string{"thread": tt.id, "focus": "true"})
		if connect.CodeOf(err) != tt.wantCode && !(tt.wantCode == 0 && err == nil) {
			t.Errorf("focus %s: err %v, want code %v", tt.id, err, tt.wantCode)
		}
		got := emit.Intents()[before:]
		switch {
		case tt.wantCode != 0 && len(got) > 0:
			t.Errorf("focus %s: intents %v, want none", tt.id, got)
		case tt.wantCode == 0 && (len(got) != 1 || !proto.Equal(got[0], explicitFocusIntent("s-aaaa11112222"))):
			t.Errorf("focus %s: intents %v, want the explicit focus", tt.id, got)
		}
	}
}

// The palette's Run Thread In… (thread.move --pick) is offered in the window only for a thread
// with somewhere else to run, the rule of the GUI's menus (threadRow.ts canRunElsewhere); one
// without a project is offered its Move. The CLI is offered it for any thread, and the daemon
// says why one cannot move.
func TestMoveRowAvailability(t *testing.T) {
	inView := command.Context{ActiveThreadID: "s5", Window: true, ActiveView: "thread"}
	withProject := inView
	withProject.ActiveProjectID = "web"
	inFolder := inView
	inFolder.ActiveWorkspaceID = "w-1"
	tests := []struct {
		name    string
		ctx     command.Context
		current *v1.Thread
		want    bool
	}{
		{"two projects", withProject, &v1.Thread{ProjectId: "web", ProjectIds: []string{"api", "web"}}, true},
		{"a project and a workspace", withProject, &v1.Thread{ProjectId: "web", ProjectIds: []string{"web"}, WorkspaceId: "w-1"}, true},
		{"one project, no workspace", withProject, &v1.Thread{ProjectId: "web", ProjectIds: []string{"web"}}, false},
		{"a workspace without projects, in its folder", inFolder, &v1.Thread{WorkspaceId: "w-1"}, false},
		{"no project: its Move", inView, &v1.Thread{}, true},
		{"the CLI", command.Context{ActiveThreadID: "s5"}, &v1.Thread{ProjectId: "web", ProjectIds: []string{"web"}}, true},
		{"no thread", command.Context{Window: true, ActiveView: "pullrequests"}, nil, false},
	}
	for _, tt := range tests {
		reg, b, _ := newLifecycleRegistry(t)
		b.Current = tt.current
		c, _ := reg.Get("thread.move")
		if got := c.Rows[0].When(tt.ctx); got != tt.want {
			t.Errorf("%s: offered = %v, want %v", tt.name, got, tt.want)
		}
	}
}
