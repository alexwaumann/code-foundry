package command_test

import (
	"context"
	"encoding/json"
	"maps"
	"testing"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	layoutstore "github.com/alexwaumann/code-foundry/internal/store/layout"
	"github.com/alexwaumann/code-foundry/internal/store/layout/layouttest"
)

// A navigation that took the user's focus names its tab to the app's window, with the layout's
// revision that has it there: the window moves the keyboard into that tab's page, and into no tab
// that comes to the front after it. It does so also when it found its tab in front and changed
// nothing. Its JSON, all that a page, a plugin, a thread and --json get of it, stays the
// NavigationResult. One of each kind: an item verb's tab, an artifact's, a page's tab of the space,
// and a layout verb's.
func TestANavigationNamesItsTabWhenItTookTheFocus(t *testing.T) {
	verbs := []struct {
		name string
		args map[string]string
		// named: the reply names a tab that did not take the focus too (a layout verb's, as it did).
		named bool
	}{
		{name: "page.open", args: map[string]string{"thread": self, "path": "/wt/usage.html"}},
		{name: "artifact.open", args: map[string]string{"artifact": pageArtifact}},
		{name: "pr.dashboard.open", args: map[string]string{}},
		{name: "usage.open", args: map[string]string{}},
		{name: "thread.open", args: map[string]string{"thread": other}, named: true},
	}
	for _, v := range verbs {
		t.Run(v.name, func(t *testing.T) {
			th := richThread()
			th.Id = self
			th.CheckoutPaths = []*v1.ThreadCheckoutPath{{ProjectId: "r1", Path: "/wt"}}
			store := layouttest.New(nil)
			store.Put(twoThreads())
			if err := store.SetViewport("", layoutstore.Viewport{Width: 1600, Height: 1000}); err != nil {
				t.Fatal(err)
			}
			reg, _ := panelRegistryWith(t, &commandtest.Thread{Current: th, Others: []*v1.Thread{{Id: other}}}, panelDeps{
				windows:   1,
				artifacts: someArtifacts(),
				files:     &commandtest.Files{Files: []string{"/wt/usage.html"}, Contents: map[string]string{"/wt/usage.html": "<p>hi</p>"}},
				layout:    store,
			})
			run := func(focus string) command.Result {
				t.Helper()
				args := maps.Clone(v.args)
				args["focus"] = focus
				res, err := reg.Invoke(context.Background(), command.Context{ActiveThreadID: self}, v.name, args)
				if err != nil {
					t.Fatal(err)
				}
				return res
			}
			front := func() string {
				t.Helper()
				sp := store.Snapshot().State.Space(store.Snapshot().State.CurrentSpace)
				_, p := store.Snapshot().State.FindPane(sp.Focus)
				return p.Active
			}
			public := func(res command.Result, focused bool) {
				t.Helper()
				js, err := res.EncodeJSON()
				if err != nil {
					t.Fatal(err)
				}
				var got map[string]any
				if err := json.Unmarshal([]byte(js), &got); err != nil {
					t.Fatal(err)
				}
				if len(got) != 2 || got["focused"] != focused || got["existing"] == nil {
					t.Errorf("JSON %s; want the NavigationResult alone, focused %v", js, focused)
				}
			}

			first := run("true")
			public(first, true)
			if tab := front(); first.LayoutTab != tab || first.LayoutRevision != int64(store.Snapshot().Rev) {
				t.Errorf("first open names tab %q at %d; want %q, in front, at %d", first.LayoutTab, first.LayoutRevision, tab, store.Snapshot().Rev)
			}
			again := run("true")
			public(again, true)
			if again.LayoutTab != first.LayoutTab || again.LayoutRevision != int64(store.Snapshot().Rev) {
				t.Errorf("an open of the tab in front names %q at %d; want %q at the layout's %d", again.LayoutTab, again.LayoutRevision, first.LayoutTab, store.Snapshot().Rev)
			}
			quiet := run("false")
			public(quiet, false)
			if !v.named && (quiet.LayoutTab != "" || quiet.LayoutRevision != 0) {
				t.Errorf("an open without the focus names %q at %d; want none", quiet.LayoutTab, quiet.LayoutRevision)
			}
		})
	}
}
