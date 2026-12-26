package command_test

import (
	"errors"
	"maps"
	"strings"
	"testing"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
)

// A call that leaves out what one of the app's dialogs asks for opens that dialog for the window
// and for a page's click, and answers at once with nothing. The CLI, a thread, a plugin's process
// and a page without a click get the error that they always had.
func TestMissingArgumentsOpenTheDialogs(t *testing.T) {
	window := command.Context{Window: true, ActiveView: "projects", ActiveProjectID: "r1"}
	click := command.Context{Origin: command.OriginPage, AfterClick: true, ActiveProjectID: "r1"}
	others := map[string]command.Context{
		"the CLI":                {ActiveProjectID: "r1"},
		"a thread":               command.Context{ActiveProjectID: "r1"}.ByAgent("s1"),
		"a thread that clicked":  click.ByAgent("s1"),
		"a page without a click": {Origin: command.OriginPage, ActiveProjectID: "r1"},
		"a plugin's process":     {Origin: command.OriginPlugin, ActiveProjectID: "r1"},
	}
	existing := []*v1.Action{{Id: "a-1", ProjectId: "r1", Name: "Test", Command: "go test ./..."}}
	tests := []struct {
		name    string
		cmd     string
		args    map[string]string
		view    string
		params  map[string]string
		wantErr string // what the others get
	}{
		{name: "workspace.new without projects and a root", cmd: "workspace.new", args: map[string]string{"name": "shop"},
			view: command.ViewWorkspaceNew, wantErr: `name at least one project (or a root)`},
		{name: "action.add without a command", cmd: "action.add", args: map[string]string{"name": "Lint"},
			view: command.ViewActionAdd, params: map[string]string{"project": "r1"}, wantErr: `action.add: missing required argument "command"`},
		{name: "action.add with nothing", cmd: "action.add",
			view: command.ViewActionAdd, params: map[string]string{"project": "r1"}, wantErr: `action.add: missing required argument "name"`},
		{name: "action.edit with only the action", cmd: "action.edit", args: map[string]string{"action": "a-1"},
			view: command.ViewActionEdit, params: map[string]string{"action": "a-1", "project": "r1"}, wantErr: "nothing to change"},
	}
	for _, tt := range tests {
		registry := func(t *testing.T) (*command.Registry, *commandtest.Emitter, *commandtest.Action) {
			t.Helper()
			reg, emit, act := newRegistry(), &commandtest.Emitter{Delivered: 1, OpenWindows: 1}, &commandtest.Action{Actions: existing}
			if err := command.RegisterWorkspace(reg, listWorkspaces{}, nil, emit); err != nil {
				t.Fatal(err)
			}
			if err := command.RegisterAction(reg, command.ActionDeps{Action: act, Project: &commandtest.Project{Projects: actionProjects},
				Thread: &commandtest.Thread{Current: &v1.Thread{ProjectId: "r1", WorktreePath: actApp}}, Windows: emit}); err != nil {
				t.Fatal(err)
			}
			return reg, emit, act
		}
		for who, ctx := range map[string]command.Context{"the window": window, "a page's click": click} {
			t.Run(tt.name+" from "+who, func(t *testing.T) {
				reg, emit, act := registry(t)
				res, err := reg.Invoke(t.Context(), ctx, tt.cmd, tt.args)
				if err != nil || res.JSON != nil {
					t.Fatalf("res = %+v, err = %v, want nothing", res, err)
				}
				got := emit.Intents()
				if len(got) != 1 || got[0].GetShowView().GetName() != tt.view || !maps.Equal(got[0].GetShowView().GetParams(), tt.params) {
					t.Fatalf("intents = %v, want ShowView %s %v", got, tt.view, tt.params)
				}
				for _, req := range act.Requests() {
					switch req.(type) {
					case command.CreateActionParams, command.UpdateActionParams:
						t.Fatalf("the action was changed: %v", req)
					}
				}
			})
		}
		for who, ctx := range others {
			t.Run(tt.name+" from "+who, func(t *testing.T) {
				reg, emit, _ := registry(t)
				_, err := reg.Invoke(t.Context(), ctx, tt.cmd, tt.args)
				if !errors.Is(err, command.ErrInvalidArgs) || !strings.Contains(err.Error(), tt.wantErr) {
					t.Fatalf("err = %v, want %q", err, tt.wantErr)
				}
				if got := emit.Intents(); len(got) != 0 {
					t.Fatalf("intents = %v, want none", got)
				}
			})
		}
	}
}
