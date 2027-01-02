package plugin_test

import (
	"errors"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk"
)

// A project's or a workspace's target is the same instance as the plugin's own tab of it when it
// is selected: the id is all of the context.
func TestProjectAndWorkspaceTargets(t *testing.T) {
	e := newReaderEnv(t, nil)
	for _, tt := range []struct {
		surface, target string
		selected        command.Context
		want            pluginsdk.UiContext
	}{
		{"home", "project:p-1", command.Context{ActiveProjectID: "p-1"}, pluginsdk.UiContext{ProjectID: "p-1"}},
		{"team", "workspace:w-1", command.Context{ActiveWorkspaceID: "w-1"}, pluginsdk.UiContext{WorkspaceID: "w-1"}},
	} {
		// A thread's tab is no other instance: the page is of no thread.
		v, model := e.next(e.watchTarget(tt.surface, tt.target, "s-1"))
		if model != tt.want || v.Instance != "reader/"+tt.surface+"/"+tt.target {
			t.Errorf("%s: %s %+v, want %+v", tt.target, v.Instance, model, tt.want)
		}
		own, model := e.next(e.watchRef(plugin.SurfaceRef{Plugin: "reader", Surface: tt.surface, Context: tt.selected}))
		if own.Instance != v.Instance || model != tt.want {
			t.Errorf("%s selected: %s %+v", tt.target, own.Instance, model)
		}
	}
}

func TestProjectAndWorkspaceTargetRefusals(t *testing.T) {
	e := newReaderEnv(t, nil)
	for _, tt := range []struct {
		surface, target string
		want            error
	}{
		{"home", "project:", plugin.ErrInvalidArgument},
		{"home", "project:a b", plugin.ErrInvalidArgument},
		{"home", "project:p-gone", plugin.ErrNotFound},
		{"home", "workspace:w-1", plugin.ErrInvalidArgument},
		{"home", "worktree:/wt/one", plugin.ErrInvalidArgument},
		{"team", "workspace:p-1", plugin.ErrInvalidArgument},
		{"team", "workspace:w-gone", plugin.ErrNotFound},
		{"team", "project:p-1", plugin.ErrInvalidArgument},
		{"board", "project:p-1", plugin.ErrInvalidArgument},
	} {
		ref := plugin.SurfaceRef{Plugin: "reader", Surface: tt.surface, Target: tt.target}
		if _, _, err := e.m.WatchSurface(t.Context(), ref); !errors.Is(err, tt.want) {
			t.Errorf("%s with %q: %v, want %v", tt.surface, tt.target, err, tt.want)
		}
	}
	// Without one selected there is none to show.
	ref := plugin.SurfaceRef{Plugin: "reader", Surface: "team", Context: command.Context{ActiveWorkspaceID: "w-gone"}}
	if _, _, err := e.m.WatchSurface(t.Context(), ref); err == nil {
		t.Error("a workspace that is not there was shown")
	}
}

func TestShowViewNameOfAWorkspace(t *testing.T) {
	got := plugin.ShowViewName("reader", "team", pluginsdk.ScopeWorkspace, command.Context{ActiveWorkspaceID: "w-1", ActiveProjectID: "p-1"})
	if want := "panel.plugin.reader.team?workspace=w-1"; got != want {
		t.Errorf("%s, want %s", got, want)
	}
}
