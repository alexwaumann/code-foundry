package command_test

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/api"
	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/pageop/pageoptest"
	"github.com/alexwaumann/code-foundry/internal/store/workspace"
	"github.com/alexwaumann/code-foundry/internal/store/workspace/workspacetest"
)

func newWorkspaceRegistry(t *testing.T) (*command.Registry, *workspacetest.Fake) {
	t.Helper()
	b := bus.New()
	fake := workspacetest.New(b)
	reg := newRegistry()
	d := pageoptest.Deps()
	backend := api.NewWorkspace(fake)
	d.Workspace = backend
	reg.SetData(pageData(t, d))
	if err := command.RegisterWorkspace(reg, backend, nil); err != nil {
		t.Fatal(err)
	}
	return reg, fake
}

func TestWorkspaceCommands(t *testing.T) {
	tests := []struct {
		name     string
		cmd      string
		ctx      command.Context
		args     map[string]string
		wantErr  error
		wantMsg  []string // substrings of the message (or error)
		wantCall string   // last fake call
		wantJSON string
	}{
		{name: "new", cmd: "workspace.new", args: map[string]string{"name": "shop", "projects": "web, api ,"},
			wantMsg:  []string{"created workspace shop (w-2): 2 projects (api, web), starts in web, folder /workspaces/w-2"},
			wantCall: "Create shop", wantJSON: `"defaultPrimary":"web"`},
		{name: "new with a root and projects", cmd: "workspace.new", args: map[string]string{"name": "mono", "projects": "web", "root": "/Users/me/mono"},
			wantMsg: []string{"1 project (web), starts in workspace, root /Users/me/mono"}, wantCall: "Create mono"},
		{name: "new without projects or root", cmd: "workspace.new", args: map[string]string{"name": "x", "projects": " , "}, wantErr: command.ErrInvalidArgs, wantMsg: []string{"at least one"}},
		{name: "new without a name", cmd: "workspace.new", args: map[string]string{"projects": "web"}, wantErr: command.ErrInvalidArgs},
		{name: "a taken name, any case", cmd: "workspace.new", args: map[string]string{"name": "BASE", "projects": "web"}, wantMsg: []string{"exists"}},
		{name: "list", cmd: "workspace.list", wantMsg: []string{"base (w-1): 2 projects (api, web), starts in api"}},
		{name: "list one", cmd: "workspace.list", args: map[string]string{"workspace": "base"}, wantMsg: []string{"base (w-1): 2 projects"}},
		{name: "add a project", cmd: "workspace.edit", args: map[string]string{"add-project": "lib", "workspace": "base"},
			wantMsg: []string{"added lib; workspace base (w-1): 3 projects (api, lib, web)"}, wantCall: "Edit base +lib"},
		{name: "add a project to the active workspace", cmd: "workspace.edit", ctx: command.Context{ActiveWorkspaceID: "w-1"},
			args: map[string]string{"workspace": "active", "add-project": "lib"}, wantCall: "Edit w-1 +lib"},
		{name: "active without one", cmd: "workspace.edit", args: map[string]string{"workspace": "active", "add-project": "lib"}, wantErr: command.ErrInvalidArgs},
		{name: "edit needs a workspace", cmd: "workspace.edit", args: map[string]string{"add-project": "lib"}, wantErr: command.ErrInvalidArgs},
		{name: "edit needs a change", cmd: "workspace.edit", args: map[string]string{"workspace": "base"}, wantErr: command.ErrInvalidArgs, wantMsg: []string{"say what to change"}},
		{name: "remove a project moves the default", cmd: "workspace.edit", args: map[string]string{"remove-project": "api", "workspace": "base"},
			wantMsg: []string{"removed api; workspace base (w-1): 1 project (web), starts in web"}, wantCall: "Edit base -api"},
		{name: "rename", cmd: "workspace.rename", args: map[string]string{"name": "Store", "workspace": "base"},
			wantMsg: []string{"renamed workspace Store (w-1)"}, wantCall: "Edit base name=Store"},
		{name: "set the default primary", cmd: "workspace.edit", args: map[string]string{"primary": "workspace", "workspace": "base"},
			wantMsg: []string{"starts in workspace"}, wantCall: "Edit base primary=workspace"},
		{name: "several parts in one step", cmd: "workspace.edit", args: map[string]string{"add-project": "lib", "primary": "lib", "workspace": "base"},
			wantMsg: []string{"added lib; workspace base (w-1): 3 projects (api, lib, web), starts in lib"}, wantCall: "Edit base +lib primary=lib"},
		{name: "several projects out and in, and a name", cmd: "workspace.edit",
			args:    map[string]string{"remove-project": "api,web", "add-project": "lib", "name": "Store", "workspace": "base"},
			wantMsg: []string{"removed api, web, added lib; workspace Store (w-1): 1 project (lib), starts in lib"}, wantCall: "Edit base name=Store -api -web +lib"},
		{name: "one refused part changes nothing", cmd: "workspace.edit",
			args:    map[string]string{"add-project": "lib", "remove-project": "nope", "workspace": "base"},
			wantMsg: []string{"not a member"}, wantCall: "Edit base -nope +lib"},
		{name: "remove", cmd: "workspace.remove", args: map[string]string{"workspace": "base"},
			wantMsg: []string{"removed workspace base"}, wantCall: "Remove base"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			reg, fake := newWorkspaceRegistry(t)
			if _, err := fake.Create(context.Background(), workspace.CreateOptions{Name: "base", Members: []string{"web", "api"}, DefaultPrimary: "api"}); err != nil {
				t.Fatal(err)
			}
			res, err := reg.Invoke(context.Background(), tt.ctx, tt.cmd, tt.args, command.Confirmed(true))
			text := res.Message
			if err != nil {
				text = err.Error()
			}
			switch {
			case tt.wantErr != nil && !errors.Is(err, tt.wantErr):
				t.Fatalf("err = %v, want %v", err, tt.wantErr)
			case tt.wantErr == nil && err != nil && len(tt.wantMsg) == 0:
				t.Fatal(err)
			}
			for _, want := range tt.wantMsg {
				if !strings.Contains(text, want) {
					t.Errorf("message %q, want %q", text, want)
				}
			}
			if calls := fake.Calls(); tt.wantCall != "" && calls[len(calls)-1] != tt.wantCall {
				t.Errorf("calls %q, want the last %q", calls, tt.wantCall)
			}
			if tt.wantJSON != "" {
				j, jerr := res.EncodeJSON()
				if jerr != nil || !strings.Contains(string(j), tt.wantJSON) {
					t.Errorf("json = %s (%v), want %s", j, jerr, tt.wantJSON)
				}
			}
		})
	}
}

// Only taking a project out asks; the other parts never do.
func TestWorkspaceEditAsksOnlyToTakeOut(t *testing.T) {
	for _, tt := range []struct {
		args map[string]string
		asks bool
	}{
		{map[string]string{"workspace": "base", "add-project": "lib"}, false},
		{map[string]string{"workspace": "base", "primary": "web"}, false},
		{map[string]string{"workspace": "base", "remove-project": "api"}, true},
		{map[string]string{"workspace": "base", "add-project": "lib", "remove-project": "api"}, true},
	} {
		reg, fake := newWorkspaceRegistry(t)
		if _, err := fake.Create(context.Background(), workspace.CreateOptions{Name: "base", Members: []string{"web", "api"}, DefaultPrimary: "api"}); err != nil {
			t.Fatal(err)
		}
		_, err := reg.Invoke(context.Background(), command.Context{}, "workspace.edit", tt.args)
		var ce *command.ConfirmError
		if asked := errors.As(err, &ce); asked != tt.asks {
			t.Errorf("%v: asked %v (%v), want %v", tt.args, asked, err, tt.asks)
		} else if asked && !strings.Contains(ce.Message, "Remove api from workspace base?") {
			t.Errorf("%v: asked %q", tt.args, ce.Message)
		}
	}
}
