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
		o.Providers = appActions(t)
	})
	const entry = "ui/index.html"
	pkg := e.install(e.opts.Dir, "demo", "", pluginsdk.Manifest{Name: "demo", Protocol: pluginsdk.ProtocolVersion, Version: "1.0.0",
		Surfaces: []pluginsdk.SurfaceSpec{
			{ID: "board", Title: "Board", Entry: entry, Scope: "global"},
			{ID: "detail", Title: "Detail", Entry: entry, Scope: "pr"},
			{ID: "review", Title: "Review", Entry: entry, Scope: "pr"},
			{ID: "build", Title: "Build", Entry: entry, Scope: "item"},
			{ID: "linked", Title: "Linked", Entry: entry, Scope: "thread"},
			{ID: "hidden", Title: "Hidden", Entry: entry, Scope: "item", When: "thread.pr"},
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
		got, err := m.OpenPluginTab(ctx, plugin.SurfaceRef{Plugin: "demo", Surface: surface, Target: target, Context: command.Context{ActiveThreadID: thread}}, plugin.Placement{Focus: focus})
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
	const args = `{"view":"detail","repo":"Owner/Repo","number":42}`
	if got := call("plugin.open", args, true, nil); got != `{"existing":false,"focused":true}` {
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
		`{"view":"build","item":"../x"}`, `{"view":"board","item":"p"}`, `{"view":"detail","item":"i"}`,
		`{"view":"detail","repo":"owner/repo","number":-1}`, `{"view":"detail","repo":"owner/repo","number":"42"}`,
		`{"view":"detail","repo":"owner/repo","number":1,"item":"i"}`, `{"view":"board","plugin":"other"}`,
		`{"view":"linked","thread":"s-1"}`, `{"view":"board","focus":true}`, `{"view":null}`,
	} {
		call("plugin.open", raw, true, plugin.ErrInvalidArgument)
	}
	call("plugin.open", `{"view":"linked"}`, true, plugin.ErrFailedPrecondition)
	call("plugin.open", `{"view":"hidden","item":"one"}`, true, plugin.ErrFailedPrecondition)
	call("plugin.open", `{"view":"missing"}`, true, plugin.ErrNotFound)
	call("plugin.open", `{"view":"board","plugin":"demo"}`, true, plugin.ErrInvalidArgument) // its own goes without

	// An HTML page names the plugin whose view it opens, for the thread it acts for.
	pageFor := func(thread, raw string) (plugin.ActionResult, error) {
		t.Helper()
		a, err := m.PageAct("plugin.open", raw, "a file", thread, plugin.Upfront{})
		if err != nil {
			return plugin.ActionResult{}, err
		}
		return a.Run(ctx)
	}
	page := func(raw string) (plugin.ActionResult, error) { return pageFor("", raw) }
	if r, err := page(`{"plugin":"demo","view":"build","item":"Build-3.1"}`); err != nil || string(r.Data) != `{"existing":true,"focused":true}` {
		t.Fatalf("an HTML page opens a plugin's view: %s %v", r.Data, err)
	}
	if _, err := page(`{"plugin":"demo","view":"linked"}`); !errors.Is(err, plugin.ErrFailedPrecondition) {
		t.Errorf("a view of a thread from a page that acts for none: %v", err)
	}
	if _, err := pageFor("s-1", `{"plugin":"demo","view":"linked"}`); err != nil {
		t.Fatalf("a view of a thread from a page that acts for s-1: %v", err)
	}
	if lt := open("linked", "", "s-1", false); !lt.Existing || lt.Thread != "s-1" {
		t.Fatalf("the page's tab is not s-1's: %+v", lt)
	}
	for raw, want := range map[string]error{
		`{"view":"build","item":"Build-3.1"}`: plugin.ErrInvalidArgument, `{"plugin":"other","view":"build"}`: plugin.ErrNotFound,
		`{"plugin":"demo","view":"missing"}`: plugin.ErrNotFound,
	} {
		if _, err := page(raw); !errors.Is(err, want) {
			t.Errorf("an HTML page's %s: %v, want %v", raw, err, want)
		}
	}
	call("diff.open", `{"repo":"owner/repo","number":42,"path":["../x"]}`, true, plugin.ErrInvalidArgument)
	call("pr.open", `{"repo":"owner/repo","number":42}`, true, nil)
	for _, path := range []string{"foo", "bar"} {
		res := call("diff.open", `{"repo":"owner/repo","number":42,"path":["`+path+`"]}`, true, nil)
		var status struct{ Existing bool }
		if err := json.Unmarshal([]byte(res), &status); err != nil || status.Existing != (path == "bar") {
			t.Fatal(res)
		}
	}
	call("diff.open", `{"repo":"Owner/Repo","number":42}`, true, nil)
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
