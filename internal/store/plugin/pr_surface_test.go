package plugin_test

import (
	"context"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/layout/layouttest"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk"
)

// A page that draws one of the app's views of a pull request is told its tab's thread. The diff
// view's surface is a checkout's, and draws a pull request's diff too.
func TestPullRequestViewThread(t *testing.T) {
	const target = "pr:acme/web#7"
	pr := pluginsdk.UiContext{Repo: "acme/web", Number: 7}
	with := func(thread string) pluginsdk.UiContext { c := pr; c.ThreadID = thread; return c }
	e := newReaderEnv(t, nil)
	for _, surface := range []string{"pr", "diff"} {
		alone := "reader/" + surface + "/" + target
		seen := map[string]string{}
		for _, tt := range []struct {
			thread string
			want   pluginsdk.UiContext
		}{{"", pr}, {"s-1", with("s-1")}, {"s-2", with("s-2")}, {"gone", pr}} {
			v, model := e.next(e.watchTarget(surface, target, tt.thread))
			if model != tt.want {
				t.Errorf("%s of thread %q: %+v, want %+v", surface, tt.thread, model, tt.want)
			}
			if (v.Instance == alone) != (tt.want.ThreadID == "") {
				t.Errorf("%s of thread %q is the instance %s", surface, tt.thread, v.Instance)
			}
			if other, ok := seen[v.Instance]; ok && tt.want.ThreadID != "" {
				t.Errorf("%s of thread %q is the instance of %q", surface, tt.thread, other)
			}
			seen[v.Instance] = tt.thread
		}
	}
	// A surface that draws none of the app's views keeps its one instance for everyone.
	v, model := e.next(e.watchTarget("review", target, "s-1"))
	if v.Instance != "reader/review/"+target || model != pr {
		t.Errorf("a plain surface: %s %+v", v.Instance, model)
	}
}

// What a page keeps for a pull request is the pull request's, whichever thread the tab has: it
// was saved before a page was told of one.
func TestPullRequestViewKeepsItsPreferences(t *testing.T) {
	e := newReaderEnv(t, nil)
	first, _ := e.next(e.watchTarget("pr", "pr:acme/web#7", ""))
	saved := `{"tab":"files"}`
	if _, err := e.m.PagePreferences(first.Instance, first.PreferencesID, &saved); err != nil {
		t.Fatal(err)
	}
	second, _ := e.next(e.watchTarget("pr", "pr:acme/web#7", "s-1"))
	if got, err := e.m.PagePreferences(second.Instance, second.PreferencesID, nil); err != nil || got != saved {
		t.Errorf("with a thread: %q %v", got, err)
	}
	other, _ := e.next(e.watchTarget("pr", "pr:acme/web#8", "s-1"))
	if got, err := e.m.PagePreferences(other.Instance, other.PreferencesID, nil); err != nil || got != "" {
		t.Errorf("another pull request has %q %v", got, err)
	}
}

func TestPullRequestViewFollowsItsThread(t *testing.T) {
	e := newReaderEnv(t, nil)
	w := e.watchTarget("diff", "pr:acme/web#7", "s-1")
	e.next(w)
	plain := e.watchTarget("review", "pr:acme/web#7", "s-1")
	e.next(plain)
	e.facts.mu.Lock()
	delete(e.facts.threads, "s-1")
	e.facts.mu.Unlock()
	e.m.ContextsChanged()
	next, model := e.next(w)
	if want := (pluginsdk.UiContext{Repo: "acme/web", Number: 7}); model != want || next.Instance != "reader/diff/pr:acme/web#7" {
		t.Fatalf("its thread is gone: %s %+v", next.Instance, model)
	}
}

// The plugin's own tab is named after the pull request alone, so that opening it again finds it.
func TestPullRequestTabOfItsOwn(t *testing.T) {
	store := layouttest.New(nil)
	store.Put(stateOf(t, `{"v":1,"current_space":"sp-a","default_space":"sp-a","spaces":[{"id":"sp-a","name":"Main","focus":"p-1","root":{"t":"pane","id":"p-1","active":"t-1","tabs":[{"id":"t-1","kind":"thread","thread":"s-1"}]}}]}`))
	e := newReaderEnvWith(t, func(o *plugin.Options) { o.Tabs = tabsOver{store} })
	ref := plugin.SurfaceRef{Plugin: "reader", Surface: "pr", Target: "pr:acme/web#7", Context: command.Context{ActiveThreadID: "s-1"}}
	opened, err := e.m.OpenPluginTab(t.Context(), ref, plugin.Placement{})
	if err != nil {
		t.Fatal(err)
	}
	if _, _, tab := store.Snapshot().State.FindTab(opened.Tab); tab == nil || tab.Params["scope"] != "pr:acme/web#7" || tab.Thread != "s-1" {
		t.Fatalf("%+v", tab)
	}
}

// A surface takes the targets of its own scope, and one that draws the diff view those of a pull
// request too: a pull request's surface takes no checkout, and no other surface a pull request.
func TestTargetKinds(t *testing.T) {
	e := newReaderEnv(t, nil)
	for _, tt := range []struct {
		surface, target string
		ok              bool
	}{
		{"diff", "pr:acme/web#7", true},
		{"pr", "worktree:/nowhere", false},
		{"review", "worktree:/nowhere", false},
		{"board", "pr:acme/web#7", false},
	} {
		ctx, cancel := context.WithCancel(t.Context())
		_, _, err := e.m.WatchSurface(ctx, plugin.SurfaceRef{Plugin: "reader", Surface: tt.surface, Target: tt.target})
		cancel()
		if (err == nil) != tt.ok || (err != nil && !strings.Contains(err.Error(), "target does not match")) {
			t.Errorf("%s with %s: %v", tt.surface, tt.target, err)
		}
	}
}
