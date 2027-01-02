package command_test

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/workspace"
)

// workspace.remove's confirm says what goes: a synthetic workspace's folder to the Trash, with
// its instructions and skills; a rooted one's links only.
func TestWorkspaceRemoveConfirm(t *testing.T) {
	tests := []struct {
		ref, question, detail string
	}{
		{ref: "shop", question: "Remove the workspace “shop”?", detail: "Its folder goes to the Trash with its instructions and skills. The projects stay."},
		{ref: "mono", question: "Remove the workspace “mono”?", detail: "Its root folder /Users/me/mono stays with everything in it. The projects stay."},
	}
	for _, tt := range tests {
		t.Run(tt.ref, func(t *testing.T) {
			reg, fake := newWorkspaceRegistry(t)
			ctx := context.Background()
			if _, err := fake.Create(ctx, workspace.CreateOptions{Name: "shop", Members: []string{"web"}}); err != nil {
				t.Fatal(err)
			}
			if _, err := fake.Create(ctx, workspace.CreateOptions{Name: "mono", RootPath: "/Users/me/mono"}); err != nil {
				t.Fatal(err)
			}
			_, err := reg.Invoke(ctx, command.Context{}, "workspace.remove", map[string]string{"workspace": tt.ref})
			var ce *command.ConfirmError
			if !errors.As(err, &ce) {
				t.Fatalf("err = %v, want a ConfirmError", err)
			}
			if ce.Message != tt.question || ce.Detail != tt.detail || ce.Label != "Remove workspace" {
				t.Fatalf("asked %q / %q / %q, want %q / %q / Remove workspace", ce.Message, ce.Detail, ce.Label, tt.question, tt.detail)
			}
		})
	}
}

// workspace.edit --remove-project asks first, naming the project and the workspace by name and
// saying nothing on disk goes.
func TestWorkspaceEditRemoveProjectConfirm(t *testing.T) {
	tests := []struct {
		name string
		ctx  command.Context
		args map[string]string
		want string
	}{
		{name: "named workspace", args: map[string]string{"remove-project": "api", "workspace": "w-1"}, want: "Remove api from workspace shop? Nothing on disk is deleted"},
		{name: "the active workspace", ctx: command.Context{ActiveWorkspaceID: "w-1"}, args: map[string]string{"remove-project": "api", "workspace": "active"}, want: "Remove api from workspace shop?"},
		{name: "an unknown workspace: the static prompt", args: map[string]string{"remove-project": "api", "workspace": "nope"}, want: "Remove api from the workspace?"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			reg, fake := newWorkspaceRegistry(t)
			ctx := context.Background()
			if _, err := fake.Create(ctx, workspace.CreateOptions{Name: "shop", Members: []string{"web", "api"}}); err != nil {
				t.Fatal(err)
			}
			_, err := reg.Invoke(ctx, tt.ctx, "workspace.edit", tt.args)
			var ce *command.ConfirmError
			if !errors.As(err, &ce) {
				t.Fatalf("err = %v, want a ConfirmError", err)
			}
			if !strings.Contains(ce.Message, tt.want) {
				t.Fatalf("confirm %q, want %q", ce.Message, tt.want)
			}
			for _, call := range fake.Calls() {
				if strings.HasPrefix(call, "RemoveProject") {
					t.Fatalf("calls %v: removed before the confirm", fake.Calls())
				}
			}
		})
	}
}
