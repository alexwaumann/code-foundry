package command_test

import (
	"context"
	"errors"
	"maps"
	"testing"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/internal/layout"
	"github.com/alexwaumann/code-foundry/internal/store/layout/layouttest"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// project.open shows the Projects page's tab; --project or --workspace says which page in the
// tab's params (a workspace by its id, from its id or name), and --worktree the row to pick there.
// No intent goes out: the tab says it all.
func TestProjectOpen(t *testing.T) {
	ws := listWorkspaces{ws: []*v1.Workspace{{Id: "w-1", Name: "Platform"}}}
	tests := []struct {
		name    string
		args    map[string]string
		want    map[string]string
		wantErr string // "not found", or "arg" for an ArgError
	}{
		{name: "no args: the page the window showed last", args: nil, want: nil},
		{name: "a project", args: map[string]string{"project": "r1"}, want: map[string]string{"project": "r1"}},
		{name: "a workspace by id", args: map[string]string{"workspace": "w-1"}, want: map[string]string{"workspace": "w-1"}},
		{name: "a workspace by name, any case", args: map[string]string{"workspace": "platform"}, want: map[string]string{"workspace": "w-1"}},
		{name: "an unknown workspace", args: map[string]string{"workspace": "gone"}, wantErr: "not found"},
		{name: "both", args: map[string]string{"project": "r1", "workspace": "w-1"}, wantErr: "arg"},
		{name: "a worktree: its row on the project's page", args: map[string]string{"project": "r1", "worktree": "/wt/x"}, want: map[string]string{"project": "r1", "worktree": "/wt/x"}},
		{name: "a worktree without its project", args: map[string]string{"worktree": "/wt/x"}, wantErr: "arg"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			reg := newRegistry()
			emit := &commandtest.Emitter{Delivered: 1, OpenWindows: 1}
			store := layouttest.New(nil)
			if err := command.RegisterView(reg, command.ViewDeps{Emitter: emit, Workspaces: ws, Layout: store}); err != nil {
				t.Fatal(err)
			}
			res, err := reg.Invoke(context.Background(), command.Context{ActiveThreadID: "s1", Window: true, ActiveView: "thread"}, "project.open", tt.args)
			if tt.wantErr != "" {
				var ce *connect.Error
				var ae *command.ArgError
				if ok := (tt.wantErr == "arg" && errors.As(err, &ae)) || (tt.wantErr == "not found" && errors.As(err, &ce) && ce.Code() == connect.CodeNotFound); !ok {
					t.Fatalf("err = %v, want %v", err, tt.wantErr)
				}
				if ops := store.Ops(); len(ops) != 0 {
					t.Errorf("ops = %v on an error, want none", ops)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if got := emit.Intents(); len(got) != 0 {
				t.Fatalf("intents = %v, want none", got)
			}
			if _, ok := res.JSON.(pageapi.NavigationResult); !ok {
				t.Fatalf("json = %T, want a page's NavigationResult", res.JSON)
			}
			var tb *layout.Tab
			for _, sp := range store.Snapshot().State.Spaces {
				for _, p := range layout.Panes(sp.Root) {
					for _, x := range p.Tabs {
						if x.Kind == "projects" {
							tb = x
						}
					}
				}
			}
			if tb == nil || tb.Kind != "projects" || !maps.Equal(tb.Params, tt.want) && (len(tb.Params) != 0 || len(tt.want) != 0) {
				t.Errorf("tab = %+v, want projects with %v", tb, tt.want)
			}
		})
	}
}

// A row asked for is the moment's: the next project.open without --worktree takes it out of the
// tab, also when it keeps the page the tab shows.
func TestProjectOpenLeavesAnEarlierRow(t *testing.T) {
	ws := listWorkspaces{ws: []*v1.Workspace{{Id: "w-1", Name: "Platform"}}}
	asked := map[string]string{"project": "r1", "worktree": "/wt/x"}
	for _, tt := range []struct {
		name string
		then map[string]string
		want map[string]string
	}{
		{name: "the index", then: nil, want: nil},
		{name: "the same project", then: map[string]string{"project": "r1"}, want: map[string]string{"project": "r1"}},
		{name: "a workspace", then: map[string]string{"workspace": "w-1"}, want: map[string]string{"workspace": "w-1"}},
	} {
		t.Run(tt.name, func(t *testing.T) {
			reg := newRegistry()
			store := layouttest.New(nil)
			if err := command.RegisterView(reg, command.ViewDeps{Emitter: &commandtest.Emitter{Delivered: 1, OpenWindows: 1}, Workspaces: ws, Layout: store}); err != nil {
				t.Fatal(err)
			}
			uctx := command.Context{Window: true, ActiveView: "thread"}
			for _, args := range []map[string]string{asked, tt.then} {
				if _, err := reg.Invoke(context.Background(), uctx, "project.open", args); err != nil {
					t.Fatal(err)
				}
			}
			var got map[string]string
			for _, sp := range store.Snapshot().State.Spaces {
				for _, p := range layout.Panes(sp.Root) {
					for _, x := range p.Tabs {
						if x.Kind == "projects" {
							got = x.Params
						}
					}
				}
			}
			if !maps.Equal(got, tt.want) {
				t.Errorf("params = %v, want %v", got, tt.want)
			}
		})
	}
}
