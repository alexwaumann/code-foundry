package command_test

import (
	"context"
	"errors"
	"strings"
	"testing"

	"connectrpc.com/connect"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/workspace"
	"github.com/alexwaumann/code-foundry/internal/store/workspace/workspacetest"
	"github.com/alexwaumann/code-foundry/internal/windowdialog"
)

// newEditDialogEnv is workspace.edit over the workspace fake, with one window in front that does
// do with each dialog that a caller waits for. The workspace "shop" has web and api.
func newEditDialogEnv(t *testing.T, do func(reg *command.Registry, params map[string]string)) (*command.Registry, *workspacetest.Fake, chan shownView, string) {
	t.Helper()
	reg, fake := newWorkspaceRegistry(t)
	shown := make(chan shownView, 8)
	window := dialogWindow{shown: shown}
	if do != nil {
		window.do = func(_ string, params map[string]string) { do(reg, params) }
	}
	windows := &frontWindows{open: []string{"w1"}}
	reg.SetDialogs(command.AppDialogs{Emitter: window, Waits: windowdialog.New[command.DialogAnswer](windows, command.DialogWords)})
	if err := command.RegisterDialogAnswers(reg); err != nil {
		t.Fatal(err)
	}
	w, err := fake.Create(context.Background(), workspace.CreateOptions{Name: "shop", Members: []string{"web", "api"}})
	if err != nil {
		t.Fatal(err)
	}
	return reg, fake, shown, w.ID
}

// A caller's workspace.edit with ask opens the Edit Workspace dialog for the workspace, with what
// the call gives filled in, and hears what the user saved there. (That the window's save takes a
// project out without a question is TestRemovingAMemberAsksUnlessTheToastCanTakeItBack's.)
func TestWorkspaceEditDialog(t *testing.T) {
	for who, ctx := range map[string]command.Context{"a page's click": pageClick, "the user's own terminal": ownTerminal} {
		t.Run(who, func(t *testing.T) {
			reg, fake, shown, id := newEditDialogEnv(t, func(reg *command.Registry, p map[string]string) {
				args := map[string]string{"workspace": p["workspace"], "name": "store", "dialog": p["id"], "window": p["window"]}
				if _, err := reg.Invoke(context.Background(), theWindow, "workspace.edit", args); err != nil {
					panic(err)
				}
			})
			res, err := reg.Invoke(t.Context(), ctx, "workspace.edit", map[string]string{"workspace": "shop", "name": "store", "add-project": "lib", "primary": "web"}, command.Ask())
			if err != nil || !strings.Contains(res.Message, "store") {
				t.Fatalf("res = %+v, err = %v, want the saved workspace", res, err)
			}
			got := <-shown
			if got.name != command.ViewWorkspaceEdit || got.params["workspace"] != id || got.params["name"] != "store" || got.params["add-project"] != "lib" || got.params["primary"] != "web" {
				t.Errorf("ShowView %s %v, want the dialog for %s with the name, the project and the start filled in", got.name, got.params, id)
			}
			if _, ok := got.params["remove-project"]; ok {
				t.Errorf("ShowView %v: a param the call did not give", got.params)
			}
			if calls := fake.Calls(); !strings.HasPrefix(calls[len(calls)-1], "Edit "+id) {
				t.Errorf("calls %q, want the window's edit last", calls)
			}
		})
	}
}

// The dialog is refused before it shows for a workspace that is not there and for the root, which
// it does not ask about.
func TestWorkspaceEditDialogRefused(t *testing.T) {
	tests := []struct {
		name string
		args map[string]string
		want func(error) bool
	}{
		{name: "no such workspace", args: map[string]string{"workspace": "nope"}, want: func(err error) bool { return connect.CodeOf(err) == connect.CodeNotFound }},
		{name: "the root", args: map[string]string{"workspace": "shop", "root": "/Users/me/shop"}, want: func(err error) bool { return errors.Is(err, command.ErrInvalidArgs) }},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			reg, _, shown, _ := newEditDialogEnv(t, nil)
			_, err := reg.Invoke(t.Context(), pageClick, "workspace.edit", tt.args, command.Ask())
			if !tt.want(err) {
				t.Fatalf("err = %v", err)
			}
			select {
			case v := <-shown:
				t.Fatalf("ShowView %v, want none", v)
			default:
			}
		})
	}
}
