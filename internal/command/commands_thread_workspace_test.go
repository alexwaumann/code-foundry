package command_test

import (
	"context"
	"errors"
	"slices"
	"testing"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
)

// TestThreadWorkspaceAndNewLike covers thread.edit --workspace (set or clear a thread's
// workspace reference) and thread.new --like ("New thread on this branch").
func TestThreadWorkspaceAndNewLike(t *testing.T) {
	auto := v1.PermissionMode_PERMISSION_MODE_AUTO
	tests := []struct {
		name      string
		cmd       string
		ctx       command.Context
		args      map[string]string
		current   *v1.Thread
		hints     []string
		wantErr   error
		wantMsg   string
		wantReqs  []any
		wantWarns []string
		wantFocus bool
	}{
		{name: "workspace: set on the context thread", cmd: "thread.edit", ctx: command.Context{ActiveThreadID: "s-c"},
			args: map[string]string{"workspace": "shop"}, current: &v1.Thread{Name: "fix"},
			wantMsg:  "thread fix (s-c): references workspace shop from its next start",
			wantReqs: []any{commandtest.GetThread{ID: "s-c"}, commandtest.SetThreadWorkspace{ID: "s-c", Workspace: "shop"}}},
		{name: "workspace: clear", cmd: "thread.edit", args: map[string]string{"thread": "s-c", "workspace": "none"},
			wantMsg:  "thread s-c: references no workspace from its next start",
			wantReqs: []any{commandtest.GetThread{ID: "s-c"}, commandtest.SetThreadWorkspace{ID: "s-c"}}},
		{name: "workspace: no thread in the GUI", cmd: "thread.edit", ctx: command.Context{Window: true, ActiveView: "pullrequests"}, args: map[string]string{"workspace": "shop"}, wantErr: command.ErrNotApplicable},

		{name: "new-like: the context thread, only a prompt", cmd: "thread.new", ctx: command.Context{ActiveThreadID: "s-src", Window: true, ActiveView: "thread", ActiveProjectID: "web"},
			args:      map[string]string{"like": "active", "prompt": "next step"},
			wantMsg:   "created thread s1 in  (no project)", // the fake's thread has none, as a like of a no-project thread
			wantReqs:  []any{command.CreateThreadParams{LikeThreadID: "s-src", InitialPrompt: "next step", PermissionMode: auto}},
			wantFocus: true},
		{name: "new-like: set up in the background", cmd: "thread.new", ctx: command.Context{Window: true, ActiveView: "compose", ActiveProjectID: "web"}, args: map[string]string{"like": "s-src", "background-setup": "true", "draft-json": "{}"},
			wantMsg:   "created thread s1; it is being set up",
			wantReqs:  []any{command.CreateThreadParams{LikeThreadID: "s-src", PermissionMode: auto, BackgroundSetup: true, DraftJSON: "{}"}},
			wantFocus: true},
		{name: "new-like: another primary and the composer's options", cmd: "thread.new", ctx: command.Context{Window: true, ActiveView: "compose", ActiveProjectID: "web"},
			args: map[string]string{"like": "s-src", "project": "api", "model": "claude-opus-5-5[1m]", "effort": "low", "permission": "supervised",
				"prompt": "p", "composer-prompt": "p [/x](cf-skill://x)", "attachments": "/a/1.png\n/a/2.pdf", "name": "n", "focus": "false"},
			hints:   []string{"web @ feat/x is also open in fix (s-src)"},
			wantMsg: "created thread n (s1) in ",
			wantReqs: []any{command.CreateThreadParams{LikeThreadID: "s-src", ProjectID: "api", Model: "claude-opus-5-5[1m]", Effort: "low",
				PermissionMode: v1.PermissionMode_PERMISSION_MODE_SUPERVISED, InitialPrompt: "p", ComposerPrompt: "p [/x](cf-skill://x)",
				Attachments: []string{"/staged/a/1.png", "/staged/a/2.pdf"}, Name: "n"}},
			wantWarns: []string{"web @ feat/x is also open in fix (s-src)"}},
		{name: "new-like: no thread in the GUI", cmd: "thread.new", ctx: command.Context{Window: true, ActiveView: "pullrequests"},
			args: map[string]string{"like": "active", "prompt": "p"}, wantErr: command.ErrInvalidArgs},
		{name: "new-like: a thread in its workspace's folder in the GUI", cmd: "thread.new", ctx: command.Context{ActiveThreadID: "s-src", Window: true, ActiveView: "thread", ActiveWorkspaceID: "w-1"},
			args: map[string]string{"like": "active", "prompt": "p", "focus": "false"}, wantMsg: "created thread s1 in  (no project)",
			wantReqs: []any{command.CreateThreadParams{LikeThreadID: "s-src", InitialPrompt: "p", PermissionMode: auto}}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			reg, b, e := newLifecycleRegistry(t)
			b.Current, b.Hints = tt.current, tt.hints
			res, err := reg.Invoke(context.Background(), tt.ctx, tt.cmd, tt.args)
			if tt.wantErr != nil {
				if !errors.Is(err, tt.wantErr) {
					t.Fatalf("err = %v, want %v", err, tt.wantErr)
				}
				if len(b.Requests()) != 0 {
					t.Errorf("requests = %v, want none", b.Requests())
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if res.Message != tt.wantMsg {
				t.Errorf("message = %q, want %q", res.Message, tt.wantMsg)
			}
			if got := b.Requests(); !slices.EqualFunc(got, tt.wantReqs, commandtest.Equal) {
				t.Errorf("requests = %v, want %v", got, tt.wantReqs)
			}
			if !slices.Equal(res.Warnings, tt.wantWarns) {
				t.Errorf("warnings = %q, want %q", res.Warnings, tt.wantWarns)
			}
			if got := len(e.Intents()) > 0; got != tt.wantFocus {
				t.Errorf("focus intent = %v, want %v", got, tt.wantFocus)
			}
		})
	}
}

// The palette's New thread on this branch is offered for a thread with a project or a workspace,
// the rule of the GUI's menus (threadRow.ts canNewLike): a thread without a project has no
// branch to start on. The CLI still copies one.
func TestNewLikeRowAvailability(t *testing.T) {
	reg, _, _ := newLifecycleRegistry(t)
	c, _ := reg.Get("thread.new")
	i := slices.IndexFunc(c.Rows, func(r command.Row) bool { return r.Args["like"] != "" })
	if i < 0 {
		t.Fatal("no New thread on this branch row")
	}
	tests := []struct {
		name string
		ctx  command.Context
		want bool
	}{
		{"a thread with a project", command.Context{ActiveThreadID: "s-src", Window: true, ActiveView: "thread", ActiveProjectID: "web"}, true},
		{"a thread in a workspace's folder", command.Context{ActiveThreadID: "s-src", Window: true, ActiveView: "thread", ActiveWorkspaceID: "w-1"}, true},
		{"a thread without a project", command.Context{ActiveThreadID: "s-src", Window: true, ActiveView: "thread"}, false},
		{"no thread", command.Context{Window: true, ActiveView: "pullrequests"}, false},
		{"the CLI", command.Context{ActiveThreadID: "s-src"}, true},
	}
	for _, tt := range tests {
		if got := c.Rows[i].When(tt.ctx); got != tt.want {
			t.Errorf("%s: offered = %v, want %v", tt.name, got, tt.want)
		}
	}
}
