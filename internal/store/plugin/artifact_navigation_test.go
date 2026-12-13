package plugin_test

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/store/layout/layouttest"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
)

func TestArtifactNavigation(t *testing.T) {
	const sha = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
	const slug = "org/repo"
	const target = `{"repo":"Org/Repo","number":7`
	const link = "https://example.com/guide"
	store := layouttest.New(nil)
	store.Put(stateOf(t, `{"v":1,"current_space":"sp-a","default_space":"sp-a","spaces":[{"id":"sp-a","name":"Main","focus":"p-1","root":{"t":"pane","id":"p-1","active":"t-1","tabs":[{"id":"t-1","kind":"thread","thread":"s-1"}]}}]}`))
	e := newEnv(t, func(o *plugin.Options) {
		o.Tabs = tabsOver{store}
		o.Resources = readResource(func(_ context.Context, q plugin.ResourceQuery) (json.RawMessage, error) {
			if q.Name == "pr.dashboard" {
				return json.RawMessage(`{"projectOpen":{"searchURL":"https://github.com/search?q=open"}}`), nil
			}
			if q.Name != "pr.detail" || q.Repo != slug || q.Number != 7 {
				t.Errorf("unexpected query: %+v", q)
			}
			return json.RawMessage(`{"detail":{"pullRequest":{"repoSlug":"org/repo","number":7,"headRef":"topic","headSHA":"` + sha + `"},"body":"[Guide](` + link + `)"}}`), nil
		})
	})
	m := e.start()
	call := func(name, group, raw, want string) {
		t.Helper()
		if g, ok := plugin.ArtifactNavigationGroup(name); !ok || g != group {
			t.Fatalf("%s group %s", name, g)
		}
		got, err := m.NavigateArtifact(t.Context(), "Board", name, raw)
		if err != nil || string(got) != want {
			t.Fatalf("%s returned %s %v want %s", name, got, err, want)
		}
	}
	const opened = `{"existing":false,"focused":true}`
	const reused = `{"existing":true,"focused":true}`
	call("pr.show", "pr.read", target+"}", opened)
	call("pr.show", "pr.read", target+"}", reused)
	call("pr.diff.show", "pr.read", target+`,"path":"src/main.go"}`, opened)
	tabs := store.Snapshot().State.Spaces[0].Root.Tabs
	if len(tabs) != 3 {
		t.Fatalf("tabs: %+v", tabs)
	}
	for _, tab := range tabs {
		if tab.Kind == "thread" {
			continue
		}
		if tab.Thread != "" || tab.Params["slug"] != slug || tab.Params["number"] != "7" || tab.Kind == "prdiff" && tab.Params["path"] != "src/main.go" {
			t.Fatalf("tab inherited a thread or lost its target: %+v", tab)
		}
	}
	for _, name := range []string{"pr.link.copy", "pr.github.open"} {
		call(name, "pr.read", target+"}", `"https://github.com/org/repo/pull/7"`)
	}
	call("pr.branch.copy", "pr.read", target+`,"headSha":"`+sha+`"}`, `"topic"`)
	call("pr.search.open", "pr.read", `{"kind":"open"}`, `"https://github.com/search?q=open"`)
	call("pr.link.open", "pr.read", target+`,"url":"`+link+`"}`, `{"url":"`+link+`","caller":"Board"}`)
	for _, op := range []string{"link", "ask", "explain", "fix"} {
		call("pr.thread."+op, "pr.tasks", target+"}", `{"repo":"org/repo","number":7,"caller":"Board"}`)
	}
	call("pr.thread.task", "pr.tasks", target+`,"kind":"checks"}`, `{"repo":"org/repo","number":7,"caller":"Board","kind":"checks"}`)
	before := store.Snapshot().Rev
	for _, tc := range []struct{ name, raw string }{
		{"surface.open", `{"surface":"anything"}`}, {"thread.open", "{}"}, {"terminal.new", "{}"}, {"pr.merge", target + "}"},
		{"pr.show", target + `,"thread":"s-1"}`}, {"pr.show", `{"repo":"Org/Repo"}`}, {"pr.diff.show", target + `,"path":"../bad"}`},
		{"pr.thread.link", target + `,"id":"s-1"}`}, {"pr.thread.ask", target + `,"question":"unreviewed"}`},
		{"pr.thread.task", target + `,"kind":"anything"}`}, {"pr.thread.fix", target + `,"caller":"Other"}`},
		{"pr.branch.copy", target + `,"headSha":"` + strings.Repeat("b", 40) + `"}`},
		{"pr.link.open", target + `,"url":"https://example.com/absent"}`}, {"pr.search.open", `{"kind":"other"}`},
	} {
		if _, err := m.NavigateArtifact(t.Context(), "Board", tc.name, tc.raw); !errors.Is(err, plugin.ErrInvalidArgument) && !errors.Is(err, plugin.ErrFailedPrecondition) {
			t.Errorf("%s %s: %v", tc.name, tc.raw, err)
		}
	}
	if store.Snapshot().Rev != before {
		t.Fatal("rejected navigation changed the layout")
	}
}
