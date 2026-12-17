package daemon

import (
	"sync"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	core "github.com/alexwaumann/code-foundry/internal/layout"
	layoutstore "github.com/alexwaumann/code-foundry/internal/store/layout"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/internal/termlabel"
	"github.com/alexwaumann/code-foundry/pluginsdk"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func TestCompanionLifecycle(t *testing.T) {
	e := newGlueEnv(t, []thread.Thread{th("th-a")}, nil)
	e.apply(&core.OpenThread{Thread: "th-a", Focus: true})
	src := e.apply(&core.OpenSurface{Tab: &core.Tab{Kind: "plugin.pulse.activity", Thread: "th-a"}, Focus: true})
	host := func() *pluginCompanions {
		return &pluginCompanions{layout: e.layout, terminals: e.terms, emitter: &commandtest.Emitter{Delivered: 1, OpenWindows: 1},
			threads: func() *thread.Snapshot { return &thread.Snapshot{Threads: []thread.Thread{th("th-a")}} }}
	}
	c := host()
	req := plugin.CompanionRequest{Label: "Pulse", Link: "key", Instance: "pulse/activity/thread:th-a", ThreadID: "th-a"}
	call := func(op pluginsdk.CompanionOp) pageapi.CompanionState {
		t.Helper()
		p := req
		p.Op = op
		state, err := c.Companion(t.Context(), p)
		if err != nil {
			t.Errorf("%s: %v", op, err)
		}
		return state
	}
	if call(pluginsdk.CompanionStatus).State != "missing" {
		t.Fatal("unexpected prior link")
	}
	var wg sync.WaitGroup
	for range 8 {
		wg.Go(func() { call(pluginsdk.CompanionOpen) })
	}
	wg.Wait()
	terms := e.terms.List(t.Context())
	if len(terms) != 1 || terms[0].Cwd != glueWT || terms[0].Labels[termlabel.Thread] != "th-a" || termlabel.IsPlugin(terms[0].Labels) {
		t.Fatalf("expected one ordinary thread shell, got %+v", terms)
	}
	tb, hidden := core.FindCompanion(e.state(), req.Link)
	if hidden || tb == nil || tb.Params[core.TerminalParam] != terms[0].ID || tb.Params[core.CompanionPluginParam] != "Pulse" {
		t.Fatalf("link: %+v", tb)
	}
	sp, pane, _ := e.state().FindTab(tb.ID)
	if sp.Focus != pane.ID || pane.ID == src.Result.Pane {
		t.Fatal("terminal did not open in an adjacent pane")
	}

	e.apply(&core.MoveTab{Tab: tb.ID, Pane: src.Result.Pane})
	e.apply(&core.FocusTab{Tab: src.Result.Tab})
	call(pluginsdk.CompanionOpen)
	if _, p, _ := e.state().FindTab(tb.ID); p == nil || p.ID != src.Result.Pane || p.Active != tb.ID {
		t.Fatal("open did not focus the shell in the pane the user moved it to")
	}
	e.apply(&core.CloseThread{Thread: "th-a"})
	if state := call(pluginsdk.CompanionStatus); state.State != "hidden" || state.Retained {
		t.Fatalf("after closing thread: %+v", state)
	}
	c = host()
	if call(pluginsdk.CompanionFocus).State != "open" {
		t.Fatal("did not recover the running shell")
	}
	tb, hidden = core.FindCompanion(e.state(), req.Link)
	if hidden || tb == nil || tb.Params[core.TerminalParam] != terms[0].ID {
		t.Fatalf("restored tab: %+v", tb)
	}
	e.apply(&core.OpenThread{Thread: "th-a", Focus: true})
	e.apply(&core.SetClosesWithThread{Tab: tb.ID, On: false})
	e.apply(&core.CloseThread{Thread: "th-a"})
	if state := call(pluginsdk.CompanionStatus); state.State != "open" || !state.Retained {
		t.Fatalf("lost user retention: %+v", state)
	}
	call(pluginsdk.CompanionDetach)
	if call(pluginsdk.CompanionStatus).State != "missing" || !e.running(terms[0].ID) {
		t.Fatal("detach did not preserve the shell")
	}
	if _, _, now := e.state().FindTab(tb.ID); now == nil || !now.Stays || now.Thread != "th-a" || now.Params[core.CompanionPluginParam] != "" {
		t.Fatalf("detached: %+v", now)
	}
	req.Op = pluginsdk.CompanionFocus
	if _, err := c.Companion(t.Context(), req); err == nil {
		t.Fatal("focus recreated a detached link")
	}
	call(pluginsdk.CompanionOpen)
	if len(e.terms.List(t.Context())) != 2 {
		t.Fatal("open reclaimed the detached terminal")
	}
}

func TestCompanionGlobal(t *testing.T) {
	e := newGlueEnv(t, []thread.Thread{th("th-a")}, nil)
	e.apply(&core.OpenThread{Thread: "th-a", Focus: true})
	c := pluginCompanions{layout: e.layout, terminals: e.terms}
	for _, link := range []string{"a", "b", "a"} {
		state, err := c.Companion(t.Context(), plugin.CompanionRequest{Label: "Pulse", Link: link, Instance: "pulse/overview/global", Op: pluginsdk.CompanionOpen})
		if err != nil || !state.Retained {
			t.Fatal(state, err)
		}
		tb, _ := core.FindCompanion(e.state(), link)
		if tb == nil || tb.Thread != "" {
			t.Fatalf("global link inherited a thread: %+v", tb)
		}
	}
	if got := len(e.terms.List(t.Context())); got != 2 {
		t.Fatalf("two tasks got %d terminals", got)
	}
}

func TestCompanionPlacement(t *testing.T) {
	for _, tc := range []struct {
		name string
		w, h float64
		dir  core.Dir
	}{
		{"wide", 1400, 750, core.Row}, {"tall", 550, 1050, core.Col}, {"small", 550, 450, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			e := newGlueEnv(t, nil, nil)
			if err := e.layout.SetViewport("app", layoutstore.Viewport{Width: tc.w, Height: tc.h}); err != nil {
				t.Fatal(err)
			}
			e.apply(&core.OpenSurface{Tab: &core.Tab{Kind: "plugin.pulse.overview", Params: map[string]string{"scope": "global"}}, Focus: true})
			c := pluginCompanions{layout: e.layout, terminals: e.terms}
			req := plugin.CompanionRequest{Label: "Pulse", Link: "key", Instance: "pulse/overview/global", Op: pluginsdk.CompanionOpen}
			if _, err := c.Companion(t.Context(), req); err != nil {
				t.Fatal(err)
			}
			if root := e.state().Spaces[0].Root; root.Dir != tc.dir {
				t.Fatalf("split direction %q, want %q", root.Dir, tc.dir)
			}
		})
	}
}
