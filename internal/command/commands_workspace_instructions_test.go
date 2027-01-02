package command_test

import (
	"context"
	"errors"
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

// instructionsEnv is composer.open and workspace.instructions.edit over the layout: the workspace
// Login (web and api, no instructions yet) and Shop (web, rooted, with its CLAUDE.md); notes is in
// neither.
func instructionsEnv(t *testing.T) (*command.Registry, *layouttest.Fake) {
	t.Helper()
	ws := []*v1.Workspace{
		{Id: "ws-1", Name: "Login", Members: []string{"pj-1", "pj-2"}, ManagedDir: "/Users/me/.code-foundry/workspaces/ws-1"},
		{Id: "ws-2", Name: "Shop", Members: []string{"pj-1"}, RootPath: "/Users/me/shop", Instructions: "/Users/me/shop/CLAUDE.md"},
	}
	projects := projectList{{Id: "pj-1", Name: "web"}, {Id: "pj-2", Name: "api"}, {Id: "pj-3", Name: "notes"}, {Id: "pj-4", Name: "workspace"}}
	reg, store := newRegistry(), layouttest.New(nil)
	if err := errors.Join(
		command.RegisterLayout(reg, command.LayoutDeps{Layout: store, Thread: &commandtest.Thread{}, Projects: projects, Workspaces: workspaceList(ws)}),
		command.RegisterWorkspace(reg, listWorkspaces{ws: ws}, nil),
	); err != nil {
		t.Fatal(err)
	}
	store.Put(seeded())
	return reg, store
}

// composer.open --primary picks where a workspace's thread starts: one of its projects, by id or
// name, or its folder. A project of the same name that is not in it does not take the keyword's place.
func TestComposerOpenPrimary(t *testing.T) {
	reg, store := instructionsEnv(t)
	for _, tt := range []struct {
		name string
		args map[string]string
		want string
	}{
		{"a project by name", map[string]string{"workspace": "Login", "primary": "api"}, "pj-2"},
		{"a project by id", map[string]string{"workspace": "ws-1", "primary": "pj-1"}, "pj-1"},
		{"its folder", map[string]string{"workspace": "ws-1", "primary": "workspace"}, "workspace"},
	} {
		res, err := reg.Invoke(context.Background(), fromApp, "composer.open", tt.args)
		if err != nil {
			t.Fatalf("%s: %v", tt.name, err)
		}
		_, _, tb := store.Snapshot().State.FindTab(res.LayoutTab)
		if tb.Params[core.PrimaryParam] != tt.want || tb.Params["workspace"] != "ws-1" {
			t.Errorf("%s: params %v, want primary %s in ws-1", tt.name, tb.Params, tt.want)
		}
	}
	for _, tt := range []struct {
		args map[string]string
		want string
	}{
		{map[string]string{"workspace": "ws-1", "primary": "notes"}, "is no project of workspace"},
		{map[string]string{"project": "web", "primary": "web"}, "a primary needs --workspace"},
		{map[string]string{"workspace": "ws-1", "primary": " "}, "give a project of the workspace"},
	} {
		if _, err := reg.Invoke(context.Background(), fromApp, "composer.open", tt.args); !errors.Is(err, command.ErrInvalidArgs) || !strings.Contains(err.Error(), tt.want) {
			t.Errorf("%v: %v, want an invalid argument with %q", tt.args, err, tt.want)
		}
	}
	if _, err := reg.Invoke(context.Background(), fromApp, "composer.open", map[string]string{"workspace": "nope", "primary": "web"}); connect.CodeOf(err) != connect.CodeNotFound {
		t.Errorf("an unknown workspace: %v, want not found", err)
	}
}

// workspace.instructions.edit opens the space's empty composer in the workspace's folder, with a
// draft that says where its instructions and skills are and ends where the user goes on. A draft
// the user already has stays as it is: the next one opens beside it.
func TestWorkspaceInstructionsEdit(t *testing.T) {
	reg, store := instructionsEnv(t)
	open := func(ws string) *core.Tab {
		t.Helper()
		res, err := reg.Invoke(context.Background(), fromApp, "workspace.instructions.edit", map[string]string{"workspace": ws})
		if err != nil {
			t.Fatal(err)
		}
		_, _, tb := store.Snapshot().State.FindTab(res.LayoutTab)
		if tb == nil || tb.Kind != "compose" {
			t.Fatalf("tab %s is %+v, want a composer", res.LayoutTab, tb)
		}
		return tb
	}

	none := open("Login")
	if none.Params["workspace"] != "ws-1" || none.Params[core.PrimaryParam] != "workspace" {
		t.Errorf("params %v, want ws-1 started in its folder", none.Params)
	}
	if want := "Write the instructions of workspace Login: they go in /Users/me/.code-foundry/workspaces/ws-1/CLAUDE.md. " +
		"They reach every thread in the workspace, so keep them to what spans its projects. Its skills go in " +
		"/Users/me/.code-foundry/workspaces/ws-1/.claude/skills/<name>/SKILL.md. They should say: "; none.Params[core.TextParam] != want {
		t.Errorf("text %q,\nwant %q", none.Params[core.TextParam], want)
	}

	// The user typed: the window makes the composer a draft of it.
	if _, err := store.Apply(context.Background(), &core.StartDraft{Tab: none.ID, Draft: "d-1", Label: "Mine"}, layoutstore.ApplyOptions{}); err != nil {
		t.Fatal(err)
	}
	kept := *none
	shop := open("ws-2")
	if shop.ID == none.ID {
		t.Fatalf("the draft's tab %s was taken for the next composer", none.ID)
	}
	if !strings.HasPrefix(shop.Params[core.TextParam], "Change the instructions of workspace Shop: they are in /Users/me/shop/CLAUDE.md.") ||
		!strings.HasSuffix(shop.Params[core.TextParam], "/Users/me/shop/.claude/skills/<name>/SKILL.md. Read them, then change them: ") {
		t.Errorf("text %q", shop.Params[core.TextParam])
	}
	_, _, draft := store.Snapshot().State.FindTab(kept.ID)
	if draft == nil || draft.Params[core.DraftParam] != "d-1" || draft.Params[core.TextParam] != "" {
		t.Errorf("the draft's tab is %+v, want draft d-1 as it was", draft)
	}
}

// With nothing in front it needs the workspace named; the palette picks one.
func TestWorkspaceInstructionsEditNeedsAWorkspace(t *testing.T) {
	reg, _ := instructionsEnv(t)
	if _, err := reg.Invoke(context.Background(), command.Context{Window: true, ActiveView: "thread"}, "workspace.instructions.edit", nil); !errors.Is(err, command.ErrInvalidArgs) {
		t.Errorf("err %v, want an invalid argument", err)
	}
	if _, err := reg.Invoke(context.Background(), command.Context{Window: true, ActiveView: "thread", ActiveWorkspaceID: "ws-2"}, "workspace.instructions.edit", nil); err != nil {
		t.Errorf("the active workspace: %v", err)
	}
}
