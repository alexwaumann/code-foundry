package plugin_test

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/command"
	core "github.com/alexwaumann/code-foundry/internal/layout"
	layoutstore "github.com/alexwaumann/code-foundry/internal/store/layout"
	"github.com/alexwaumann/code-foundry/internal/store/layout/layouttest"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk"
)

func TestPluginNavigation(t *testing.T) {
	ctx := t.Context()
	store := layouttest.New(nil)
	store.Put(stateOf(t, `{"v":1,"current_space":"sp-a","default_space":"sp-a","spaces":[{"id":"sp-a","name":"Main","focus":"p-1","root":{"t":"pane","id":"p-1","active":"t-1","tabs":[{"id":"t-1","kind":"thread","thread":"s-1"}]}}]}`))
	facts := &fakeFacts{threads: map[string]plugin.ThreadFacts{"s-1": {ID: "s-1", PullRequests: []plugin.PullRequestRef{{Slug: "Owner/Repo", Number: 71}}}}}
	e := newEnv(t, func(o *plugin.Options) {
		o.Tabs = tabsOver{store}
		o.Facts = facts
	})
	const entry = "ui/index.html"
	pkg := e.install(e.opts.Dir, "demo", "", pluginsdk.Manifest{Name: "demo", Protocol: 1, UIVersion: 2, Version: "1.0.0",
		Permissions: pluginsdk.Permissions{Commands: []string{"surface.open", "pr.show", "pr.diff.show", "pr.github.open", "pr.link.copy"}},
		Surfaces: []pluginsdk.SurfaceSpec{
			{ID: "board", Title: "Board", Entry: entry, Scope: "global"},
			{ID: "detail", Title: "Detail", Entry: entry, Scope: "pr"},
			{ID: "review", Title: "Review", Entry: entry, Scope: "pr"},
			{ID: "build", Title: "Build", Entry: entry, Scope: "item"},
			{ID: "linked", Title: "Linked", Entry: entry, Scope: "thread"},
			{ID: "hidden", Title: "Hidden", Entry: entry, Scope: "item", When: "thread.hasPr"},
		}})
	if err := os.MkdirAll(filepath.Join(pkg, "ui"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(pkg, entry), []byte("ok"), 0600); err != nil {
		t.Fatal(err)
	}
	m := e.start()
	if _, err := m.Enable(ctx, "demo", true); err != nil {
		t.Fatal(err)
	}
	e.waitState("demo", plugin.StateRunning)
	watch := func(ref plugin.SurfaceRef) *plugin.SurfaceView {
		t.Helper()
		c, cancel := context.WithCancel(ctx)
		t.Cleanup(cancel)
		key, ch, err := m.WatchSurface(c, ref)
		if err != nil {
			t.Fatal(err)
		}
		w := watcher{t: t, key: key, ch: ch, cancel: cancel}
		return w.view(key, func(v *plugin.SurfaceView) bool { return v.Frontend != nil })
	}
	open := func(surface, target, thread string, focus bool) plugin.ShowResult {
		t.Helper()
		got, err := m.OpenPluginTab(ctx, plugin.SurfaceRef{Plugin: "demo", Surface: surface, Target: target, Context: command.Context{ActiveThreadID: thread}}, "", focus)
		if err != nil {
			t.Fatal(err)
		}
		return got
	}
	board := watch(plugin.SurfaceRef{Plugin: "demo", Surface: "board"})
	call := func(name, args string, interactive bool, want error) string {
		t.Helper()
		before := store.Snapshot().Rev
		r, err := m.CallFrontend(ctx, plugin.FrontendCall{Instance: board.Instance, Version: board.Version, Binding: board.PreferencesID, Command: name, ArgsJSON: args, Interactive: interactive})
		if !errors.Is(err, want) || err != nil && store.Snapshot().Rev != before {
			t.Fatalf("%s %s: got %v want %v, rev %d -> %d", name, args, err, want, before, store.Snapshot().Rev)
		}
		return string(r.JSON)
	}
	const args = `{"surface":"detail","repo":"Owner/Repo","number":42}`
	if got := call("surface.open", args, true, nil); got != `{"existing":false,"focused":true}` {
		t.Fatal(got)
	}
	first := open("detail", "pr:owner/repo#42", "", true)
	if !first.Existing || first.Thread != "" {
		t.Fatal(first)
	}
	second := open("detail", "pr:owner/repo#43", "", false)
	if second.Tab == first.Tab || second.Existing || second.Focused {
		t.Fatal(second)
	}
	if again := open("detail", "pr:OWNER/repo#42", "", true); !again.Existing || again.Tab != first.Tab {
		t.Fatal(again)
	}
	if other := open("review", "pr:owner/repo#42", "", true); other.Tab == first.Tab {
		t.Fatal(other)
	}
	linked := open("detail", "", "s-1", true)
	if linked.Thread != "s-1" {
		t.Fatal(linked)
	}
	if again := open("detail", "pr:owner/repo#71", "", true); again.Tab != linked.Tab || again.Thread != "s-1" || !again.Existing {
		t.Fatal(again)
	}
	build := open("build", "item:Build-3.1", "", true)
	data, err := core.Encode(store.Snapshot().State)
	if err != nil {
		t.Fatal(err)
	}
	store.Put(stateOf(t, string(data)))
	for _, tc := range []struct {
		out                    plugin.ShowResult
		surface, target, model string
	}{
		{first, "detail", "pr:owner/repo#42", `{"repo":"owner/repo","number":42}`},
		{linked, "detail", "pr:owner/repo#71", `{"repo":"owner/repo","number":71}`},
		{build, "build", "item:Build-3.1", `{"item":"Build-3.1"}`},
	} {
		_, _, tab := store.Snapshot().State.FindTab(tc.out.Tab)
		if tab == nil || tab.Params["scope"] != tc.target || tab.Key != "plugin:demo/"+tc.surface+"/"+tc.target {
			t.Fatalf("restored %+v", tab)
		}
		v := watch(plugin.SurfaceRef{Plugin: "demo", Surface: tc.surface, Target: tab.Params["scope"]})
		if string(v.Frontend.Context) != tc.model || v.Instance != "demo/"+tc.surface+"/"+tc.target {
			t.Fatalf("restored %s %s", v.Instance, v.Frontend.Context)
		}
	}
	for _, raw := range []string{
		`{"surface":"build","item":"../x"}`, `{"surface":"board","item":"p"}`, `{"surface":"detail","item":"i"}`,
		`{"surface":"detail","repo":"owner/repo","number":-1}`, `{"surface":"detail","repo":"owner/repo","number":"42"}`,
		`{"surface":"detail","repo":"owner/repo","number":1,"item":"i"}`, `{"surface":"board","plugin":"other"}`,
		`{"surface":"linked","thread":"s-1"}`, `{"surface":"board","focus":true}`, `{"surface":null}`,
	} {
		call("surface.open", raw, true, plugin.ErrInvalidArgument)
	}
	call("surface.open", `{"surface":"linked"}`, true, plugin.ErrFailedPrecondition)
	call("surface.open", `{"surface":"hidden","item":"one"}`, true, plugin.ErrFailedPrecondition)
	call("surface.open", `{"surface":"missing"}`, true, plugin.ErrNotFound)
	call("pr.diff.show", `{"repo":"owner/repo","number":42,"path":"../x"}`, true, plugin.ErrInvalidArgument)
	for _, op := range []string{"pr.github.open", "pr.link.copy"} {
		target := `{"repo":"Owner/Repo","number":42}`
		if got := call(op, target, true, nil); got != `"https://github.com/owner/repo/pull/42"` {
			t.Fatalf("%s: %s", op, got)
		}
		call(op, target, false, plugin.ErrInvalidArgument)
		call(op, `{"repo":"owner/repo","number":42,"url":"https://example.org"}`, true, plugin.ErrInvalidArgument)
		call(op, `{"repo":"owner/repo","number":0}`, true, plugin.ErrInvalidArgument)
	}
	call("pr.show", `{"repo":"owner/repo","number":42}`, true, nil)
	for _, path := range []string{"foo", "bar"} {
		res := call("pr.diff.show", `{"repo":"owner/repo","number":42,"path":"`+path+`"}`, true, nil)
		var status struct{ Existing bool }
		if err := json.Unmarshal([]byte(res), &status); err != nil || status.Existing != (path == "bar") {
			t.Fatal(res)
		}
	}
	call("pr.diff.show", `{"repo":"Owner/Repo","number":42}`, true, nil)
	state := store.Snapshot().State
	_, _, diff := state.FindTab(state.Spaces[0].Root.Active)
	if diff == nil || diff.Kind != "prdiff" || diff.Params["path"] != "bar" {
		t.Fatalf("resumed diff: %+v", diff)
	}
	if _, err := store.Apply(ctx, &core.NewSpace{Switch: true}, layoutstore.ApplyOptions{}); err != nil {
		t.Fatal(err)
	}
	if other := open("detail", "pr:owner/repo#42", "", true); other.Tab == first.Tab || other.Space == first.Space || other.Existing {
		t.Fatal(other)
	}
}

func TestNavigationRequiresGrant(t *testing.T) {
	e := newEnv(t, nil)
	board, _, _, call := e.frontendCalls("thread.list")
	call(board, false, "surface.open", `{"surface":"detail"}`, plugin.ErrFailedPrecondition)
	call(board, false, "pr.github.open", `{"repo":"owner/repo","number":42}`, plugin.ErrFailedPrecondition)
	call(board, false, "pr.thread.link", `{"repo":"owner/repo","number":42}`, plugin.ErrFailedPrecondition)
	call(board, false, "pr.link.copy", `{"repo":"owner/repo","number":42}`, plugin.ErrFailedPrecondition)
	call(board, false, "pr.show", `{"repo":"owner/repo","number":42}`, plugin.ErrFailedPrecondition)
	call(board, false, "pr.diff.show", `{"repo":"owner/repo","number":42}`, plugin.ErrFailedPrecondition)
}

func TestPluginNavigationThreadActions(t *testing.T) {
	e := newEnv(t, nil)
	board, _, _, invoke := e.frontendCalls("pr.thread.ask", "pr.thread.explain", "pr.thread.fix", "pr.thread.link", "pr.thread.task")
	call := func(name, args string, interactive bool, want error) string {
		t.Helper()
		req := board
		req.Interactive = interactive
		return string(invoke(req, false, name, args, want).JSON)
	}
	invoke(board, true, "pr.thread.ask", `{"repo":"owner/repo","number":42}`, plugin.ErrFailedPrecondition)
	invoke(board, false, "pr.ask", `{}`, plugin.ErrFailedPrecondition)
	for _, op := range []string{"pr.thread.link", "pr.thread.ask", "pr.thread.explain", "pr.thread.fix"} {
		target := `{"repo":"Owner/Repo","number":42}`
		if got := call(op, target, true, nil); got != `{"repo":"owner/repo","number":42,"caller":"demo"}` {
			t.Fatalf("%s: %s", op, got)
		}
		call(op, target, false, plugin.ErrInvalidArgument)
		call(op, `{}`, true, plugin.ErrInvalidArgument)
	}
	for _, field := range []string{"thread", "question", "kind", "caller"} {
		call("pr.thread.ask", `{"repo":"owner/repo","number":42,"`+field+`":"other"}`, true, plugin.ErrInvalidArgument)
	}
	for _, kind := range []string{"checks", "review", "conversations", "conflicts", "behind", "review-request"} {
		if got := call("pr.thread.task", `{"repo":"Owner/Repo","number":42,"kind":"`+kind+`"}`, true, nil); got != `{"repo":"owner/repo","number":42,"caller":"demo","kind":"`+kind+`"}` {
			t.Fatalf("task %s: %s", kind, got)
		}
	}
	call("pr.thread.task", `{"repo":"owner/repo","number":42}`, true, plugin.ErrInvalidArgument)
	call("pr.thread.task", `{"repo":"owner/repo","number":42,"kind":"send"}`, true, plugin.ErrInvalidArgument)
	call("pr.thread.task", `{"repo":"owner/repo","number":42,"kind":"checks","thread":"s-1"}`, true, plugin.ErrInvalidArgument)
}
