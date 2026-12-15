package plugin_test

import (
	"errors"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk"
)

func TestWorktreeTarget(t *testing.T) {
	e := newReaderEnv(t, nil)
	open := func(target, thread string) (string, pluginsdk.UiContext) {
		t.Helper()
		v, model := e.next(e.watchTarget("diff", target, thread))
		return v.Instance, model
	}
	mine, model := open("worktree:/wt/one", "s-1")
	if want := (pluginsdk.UiContext{ProjectID: "p-1", WorktreePath: "/wt/one", ThreadID: "s-1"}); model != want {
		t.Fatalf("context %+v, want %+v", model, want)
	}
	instances := map[string]string{mine: "the thread's"}
	for _, tt := range []struct {
		name, target, thread string
		want                 pluginsdk.UiContext
	}{
		{"another thread's", "worktree:/wt/one", "s-2", pluginsdk.UiContext{ProjectID: "p-1", WorktreePath: "/wt/one", ThreadID: "s-2"}},
		{"no thread's", "worktree:/wt/one", "", pluginsdk.UiContext{ProjectID: "p-1", WorktreePath: "/wt/one"}},
		// The frame is for telling tabs apart, and no page hears of it.
		{"one that a thread framed", "worktree:s-2%3ARead%20this:/wt/one", "s-1", model},
		{"one framed otherwise", "worktree:s-2%3A:/wt/one", "s-1", model},
		{"another checkout", "worktree:/wt/two", "s-1", pluginsdk.UiContext{ProjectID: "p-2", WorktreePath: "/wt/two", ThreadID: "s-1"}},
	} {
		id, got := open(tt.target, tt.thread)
		if got != tt.want {
			t.Errorf("%s: %+v, want %+v", tt.name, got, tt.want)
		}
		if other, ok := instances[id]; ok {
			t.Errorf("%s is the same instance as %s: %s", tt.name, other, id)
		}
		instances[id] = tt.name
	}
	if again, _ := open("worktree:/wt/one", "s-1"); again != mine {
		t.Errorf("opened again it is %s, and was %s", again, mine)
	}
}

// Without a target it is the plugin's own tab, for the checkout of what is selected.
func TestWorktreeWithoutTarget(t *testing.T) {
	e := newReaderEnv(t, nil)
	v, model := e.next(e.watchRef(plugin.SurfaceRef{Plugin: "reader", Surface: "diff", Context: command.Context{ActiveWorktreePath: "/wt/one"}}))
	if v.Instance != "reader/diff/worktree:/wt/one" || model.WorktreePath != "/wt/one" {
		t.Fatalf("%s %+v", v.Instance, model)
	}
}

func TestWorktreeTargetFollowsItsThread(t *testing.T) {
	e := newReaderEnv(t, nil)
	w := e.watchTarget("diff", "worktree:/wt/one", "s-1")
	first, _ := e.next(w)
	e.facts.mu.Lock()
	delete(e.facts.threads, "s-1")
	e.facts.mu.Unlock()
	e.m.ContextsChanged()
	next, model := e.next(w)
	if want := (pluginsdk.UiContext{ProjectID: "p-1", WorktreePath: "/wt/one"}); model != want || next.Instance == first.Instance {
		t.Fatalf("its thread is gone: %s %+v", next.Instance, model)
	}
	// The checkout goes: the stream ends, and opening it again is refused.
	e.facts.mu.Lock()
	delete(e.facts.checkouts, "/wt/one")
	e.facts.mu.Unlock()
	e.m.ContextsChanged()
	for range w.ch {
	}
	ref := plugin.SurfaceRef{Plugin: "reader", Surface: "diff", Target: "worktree:/wt/one"}
	if _, _, err := e.m.WatchSurface(t.Context(), ref); !errors.Is(err, plugin.ErrFailedPrecondition) {
		t.Fatalf("a checkout that is gone: %v", err)
	}
}

func TestWorktreeTargetRefusals(t *testing.T) {
	e := newReaderEnv(t, nil)
	for target, want := range map[string]error{
		"worktree:":              plugin.ErrInvalidArgument,
		"worktree:wt/one":        plugin.ErrInvalidArgument,
		"worktree:/wt/one/":      plugin.ErrInvalidArgument,
		"worktree:/wt/../wt/one": plugin.ErrInvalidArgument,
		"worktree::/wt/one":      plugin.ErrInvalidArgument,
		"worktree:a\nb:/wt/one":  plugin.ErrInvalidArgument,
		"worktree:a:b:/wt/one":   plugin.ErrInvalidArgument,
		"worktree:" + strings.Repeat("a", 2049) + ":/wt/one": plugin.ErrInvalidArgument,
		"file:/wt/one":         plugin.ErrInvalidArgument,
		"worktree:/wt/one/src": plugin.ErrFailedPrecondition,
		"worktree:/elsewhere":  plugin.ErrFailedPrecondition,
	} {
		ref := plugin.SurfaceRef{Plugin: "reader", Surface: "diff", Target: target}
		if _, _, err := e.m.WatchSurface(t.Context(), ref); !errors.Is(err, want) {
			t.Errorf("%.60q: %v, want %v", target, err, want)
		}
	}
	// No page or link opens the app's Diff tab as one of the plugin's.
	ref := plugin.SurfaceRef{Plugin: "reader", Surface: "diff", Target: "worktree:/wt/one"}
	if _, err := e.m.OpenPluginTab(t.Context(), ref, plugin.Placement{}); !errors.Is(err, plugin.ErrFailedPrecondition) {
		t.Errorf("a tab of its own: %v", err)
	}
}
