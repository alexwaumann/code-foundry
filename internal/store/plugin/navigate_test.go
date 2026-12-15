package plugin_test

import (
	"context"
	"errors"
	"maps"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/layout"
	layoutstore "github.com/alexwaumann/code-foundry/internal/store/layout"
	"github.com/alexwaumann/code-foundry/internal/store/layout/layouttest"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// These tests hold the host to its contract with navigations of their own, one of each kind
// of destination.

type goArgs struct {
	To string `json:"to"`
}

var (
	toTab    = pageapi.NewNavigation[goArgs, pageapi.NavigationResult]("test.tab", pageapi.AnyPage)
	toTabSay = pageapi.NewNavigation[goArgs, pageapi.None]("test.silent", pageapi.AnyPage)
	intoTab  = pageapi.NewNavigation[goArgs, pageapi.NavigationResult]("test.into", pageapi.AnyPage)
	inWindow = pageapi.NewNavigation[goArgs, pageapi.None]("test.window", pageapi.AnyPage)
	toThread = pageapi.NewNavigation[goArgs, pageapi.None]("test.work", pageapi.AnyPage)
)

// way asks first when it leads to "far", and counts how often it was looked for.
type way[D any] struct {
	found *int
	to    func(string) D
}

func (way[D]) Normalize(a *goArgs) error {
	a.To = strings.ToLower(a.To)
	return nil
}

func (w way[D]) Find(_ context.Context, a goArgs) (D, error) {
	*w.found++
	var none D
	if a.To == "nowhere" {
		return none, pageapi.Errorf(pageapi.NotFound, "no such place")
	}
	return w.to(a.To), nil
}

func (way[D]) Ask(_ context.Context, a *goArgs) (*plugin.Question, error) {
	if a.To != "far" {
		return nil, nil
	}
	return &plugin.Question{Title: "Far", Message: "Go far?", Label: "Go", Tone: plugin.ToneNeutral}, nil
}

func wayEnv(t *testing.T, found *int) (*env, *layouttest.Fake) {
	t.Helper()
	store := layouttest.New(nil)
	store.Put(stateOf(t, `{"v":1,"current_space":"sp-a","default_space":"sp-a","spaces":[{"id":"sp-a","name":"Main","focus":"p-1","root":{"t":"pane","id":"p-1","active":"t-1","tabs":[{"id":"t-1","kind":"thread","thread":"s-1"}]}}]}`))
	tab := way[*layout.Tab]{found, func(to string) *layout.Tab {
		return &layout.Tab{Kind: "pullrequest", Title: to, Params: map[string]string{"slug": to, "number": "1"}}
	}}
	return newEnv(t, func(o *plugin.Options) {
		o.Tabs = tabsOver{store}
		o.Facts = &fakeFacts{threads: map[string]plugin.ThreadFacts{"s-1": {ID: "s-1"}}}
		o.Operations = []pageapi.Operation{toTab.Operation, toTabSay.Operation, intoTab.Operation, inWindow.Operation, toThread.Operation}
		o.Providers = []plugin.Provider{
			plugin.ToTab(toTab, tab), plugin.ToTab(toTabSay, tab),
			plugin.IntoTab(intoTab, way[*layout.Tab]{found, func(to string) *layout.Tab {
				return &layout.Tab{Kind: "diff", Title: "Diff", Params: map[string]string{"project": "p-1", "worktree": "/w", "head": to, "oldPath": ""}}
			}}),
			plugin.InWindow(inWindow, way[plugin.Handover]{found, func(to string) plugin.Handover { return plugin.Handover{Copy: to} }}),
			plugin.ToThread(toThread, way[plugin.ThreadWork]{found, func(to string) plugin.ThreadWork {
				return plugin.ThreadWork{Repo: to, Number: 1, Operation: "ask"}
			}}),
		}
	}), store
}

// A tab opens in the app whoever calls. It belongs to the thread of the page's own tab, which a
// trusted file does not have.
func TestNavigationToATab(t *testing.T) {
	var found int
	e, store := wayEnv(t, &found)
	board, detail, _, call := e.frontendCalls()
	tabOf := func(slug string) *layout.Tab {
		t.Helper()
		for _, pane := range layout.Panes(store.Snapshot().State.Spaces[0].Root) {
			for _, tb := range pane.Tabs {
				if tb.Params["slug"] == slug {
					return tb
				}
			}
		}
		t.Fatalf("no tab for %s", slug)
		return nil
	}
	click := detail
	click.Interactive = true
	for _, want := range []string{`{"existing":false,"focused":true}`, `{"existing":true,"focused":true}`} {
		if r := call(click, false, toTab.Name, `{"to":"Near"}`, nil); string(r.JSON) != want || r.Handover != nil || r.Asked {
			t.Errorf("%+v, want %s", r, want)
		}
	}
	if r := call(click, false, toTabSay.Name, `{"to":"quiet"}`, nil); r.JSON != nil {
		t.Errorf("a navigation that declares no result: %s", r.JSON)
	}
	if got := tabOf("near").Thread; got != "s-1" {
		t.Errorf("beside a thread's page: %q", got)
	}
	// From the CLI the tab opens behind what the user looks at.
	if r := call(board, false, toTab.Name, `{"to":"behind"}`, nil); string(r.JSON) != `{"existing":false,"focused":false}` {
		t.Errorf("%s", r.JSON)
	}
	before := store.Snapshot().Rev
	call(click, false, toTab.Name, `{"to":"nowhere"}`, plugin.ErrFailedPrecondition)
	call(click, false, toTab.Name, `{"to":"near","thread":"s-2"}`, plugin.ErrInvalidArgument)
	if store.Snapshot().Rev != before {
		t.Error("a refused navigation changed the layout")
	}

	a, err := e.m.ArtifactAction(toTab.Name, `{"to":"file"}`, "a file", false)
	if err != nil {
		t.Fatal(err)
	}
	if res, err := a.Run(t.Context()); err != nil || string(res.Data) != `{"existing":false,"focused":true}` {
		t.Errorf("%+v %v", res, err)
	}
	if got := tabOf("file").Thread; got != "" {
		t.Errorf("from a file it has the thread %q", got)
	}
}

// What the window ends is told to the window alone, after the user's yes if there is a
// question. Without a window nothing is even looked up.
func TestNavigationInTheWindow(t *testing.T) {
	var found int
	e, store := wayEnv(t, &found)
	page, _, _, call := e.frontendCalls()
	before := store.Snapshot().Rev
	click := page
	click.Interactive = true
	denied := plugin.ErrFailedPrecondition
	answer := func(name, args, id string, yes bool, want error) plugin.FrontendResult {
		t.Helper()
		req := click
		req.ConfirmationID, req.Approved = id, yes
		return call(req, false, name, args, want)
	}

	r := call(click, false, inWindow.Name, `{"to":"NEAR"}`, nil)
	if r.Handover == nil || *r.Handover != (plugin.Handover{Copy: "near"}) || r.Asked || r.JSON != nil {
		t.Errorf("%+v", r)
	}
	call(click, false, inWindow.Name, `{"to":"nowhere"}`, denied)

	const far = `{"to":"far"}`
	r = call(click, false, inWindow.Name, far, nil)
	q := r.Confirmation
	if !r.Asked || q == nil || q.Message != "Go far?" || q.Caller != "demo" || q.Thread != nil || r.Handover != nil {
		t.Fatalf("%+v %+v", r, q)
	}
	call(click, false, inWindow.Name, far, denied) // it already asks
	if r = answer(inWindow.Name, far, q.ID, true, nil); r.Handover == nil || r.Handover.Copy != "far" || r.Asked {
		t.Errorf("%+v", r)
	}
	answer(inWindow.Name, far, q.ID, true, denied)

	// The thread that the user picks is the answer, and nobody else learns which.
	const near = `{"to":"near"}`
	r = call(click, false, toThread.Name, near, nil)
	q = r.Confirmation
	if !r.Asked || q == nil || q.Thread == nil || *q.Thread != (plugin.ThreadWork{Repo: "near", Number: 1, Operation: "ask"}) || q.Caller != "demo" || q.Message != "" {
		t.Fatalf("%+v %+v", r, q)
	}
	if r = answer(toThread.Name, near, q.ID, true, nil); r.Asked || r.Handover != nil || r.JSON != nil || r.Message != "" {
		t.Errorf("%+v", r)
	}
	q = call(click, false, toThread.Name, near, nil).Confirmation
	if r = answer(toThread.Name, near, q.ID, false, nil); r.Message != "Action declined" {
		t.Errorf("%+v", r)
	}

	was := found
	for _, name := range []string{inWindow.Name, toThread.Name} {
		req := page
		req.Command, req.ArgsJSON = name, near
		_, err := e.m.CallFrontend(t.Context(), req)
		if !errors.Is(err, denied) || plugin.PageErrorText(err) != name+" goes on in the app's window, so it takes a click in the page there" {
			t.Errorf("%s without a window: %v", name, err)
		}
	}
	if found != was || store.Snapshot().Rev != before {
		t.Errorf("looked up %d times more, layout %d to %d", found-was, before, store.Snapshot().Rev)
	}
}

// A navigation into a tab changes what it names of the open one, and nothing else.
func TestNavigationIntoATab(t *testing.T) {
	var found int
	e, store := wayEnv(t, &found)
	_, detail, _, call := e.frontendCalls()
	detail.Interactive = true
	diff := func() *layout.Tab {
		t.Helper()
		for _, pane := range layout.Panes(store.Snapshot().State.Spaces[0].Root) {
			for _, tb := range pane.Tabs {
				if tb.Kind == "diff" {
					return tb
				}
			}
		}
		t.Fatal("no diff")
		return nil
	}
	call(detail, false, intoTab.Name, `{"to":"v1"}`, nil)
	if tb := diff(); tb.Title != "Diff" || tb.Thread != "s-1" || !maps.Equal(tb.Params, map[string]string{"project": "p-1", "worktree": "/w", "head": "v1"}) {
		t.Errorf("a new tab: %+v", tb)
	}
	mine := map[string]string{"project": "p-1", "worktree": "/w", "base": "ref:v0", "head": "v1", "path": "b.go", "oldPath": "a.go", "filter": "go"}
	if _, err := store.Apply(t.Context(), &layout.SetTabParams{Tab: diff().ID, Params: mine}, layoutstore.ApplyOptions{}); err != nil {
		t.Fatal(err)
	}
	if r := call(detail, false, intoTab.Name, `{"to":"v2"}`, nil); string(r.JSON) != `{"existing":true,"focused":true}` {
		t.Errorf("again: %s", r.JSON)
	}
	mine["head"] = "v2"
	delete(mine, "oldPath")
	if got := diff().Params; !maps.Equal(got, mine) {
		t.Errorf("the open tab has %v, want %v", got, mine)
	}
}
