package api

import (
	"context"
	"fmt"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/capability"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/plugin/plugintest"
)

// revertCommand asks before every run, and counts them.
func revertCommand(ran *atomic.Int32) command.Command {
	return command.Command{
		Name: "pr.revert", Title: "Revert", Category: "Test", Confirm: "Revert #{number}?", BindConfirm: "digest",
		Args: []command.ArgSpec{{Name: "repo", Type: command.String}, {Name: "number", Type: command.Int}, {Name: "digest", Type: command.String, Internal: command.ForQuestion}},
		Run: func(context.Context, command.Context, command.Args) (command.Result, error) {
			ran.Add(1)
			return command.Result{JSON: map[string]any{"number": 8}}, nil
		},
	}
}

// cf.run in a trusted page and what a plugin asks the user in the window are commands the window
// invokes. A page that does not say which file it is has no say.
func TestInvokeWithYes(t *testing.T) {
	var ran atomic.Int32
	reg := command.NewRegistry()
	if err := reg.Register(revertCommand(&ran)); err != nil {
		t.Fatal(err)
	}
	h := NewCommand(reg)
	page := func(path string) *v1.UiContext {
		return &v1.UiContext{ActiveThreadId: "s-1", Origin: v1.CallOrigin_CALL_ORIGIN_PAGE, PagePath: path}
	}
	for _, tt := range []struct {
		name string
		ctx  *v1.UiContext
		yes  bool
		runs bool
	}{
		{"a page", page("/p.html"), true, true},
		{"a page without it", page("/p.html"), false, false},
		{"a page that names no file", page(""), true, false},
		{"a plugin", &v1.UiContext{Origin: v1.CallOrigin_CALL_ORIGIN_PLUGIN}, true, true},
		{"a plugin without it", &v1.UiContext{Origin: v1.CallOrigin_CALL_ORIGIN_PLUGIN}, false, false},
		{"no context", nil, true, false},
	} {
		t.Run(tt.name, func(t *testing.T) {
			ran.Store(0)
			_, err := h.Invoke(t.Context(), connect.NewRequest(&v1.InvokeCommandRequest{Name: "pr.revert",
				Args: map[string]string{"repo": "org/repo", "number": "7"}, Context: tt.ctx, Yes: tt.yes}))
			if tt.runs != (err == nil) || tt.runs != (ran.Load() == 1) {
				t.Errorf("err = %v, ran %d, want it to run = %v", err, ran.Load(), tt.runs)
			}
			if !tt.runs && connect.CodeOf(err) != connect.CodeFailedPrecondition {
				t.Errorf("err = %v, want the question", err)
			}
		})
	}
}

// A self-contained page's yes runs a command that asks, once the page is trusted. Which
// thread gets its work is asked still.
func TestArtifactActionWithYes(t *testing.T) {
	e := newPageEnv(t)
	ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
	defer cancel()
	p := e.artifact(t, "activity.html", "<!-- cf:artifact v1 -->activity")
	var ran atomic.Int32
	reg := command.NewRegistry()
	if err := reg.Register(revertCommand(&ran)); err != nil {
		t.Fatal(err)
	}
	h := NewPage(e.store, e.root, nil).WithArtifactActions(actionsOver(t, reg), nil)
	srv := httptest.NewServer(h.Route().Handler)
	t.Cleanup(srv.Close)
	client := codefoundryv1connect.NewPageServiceClient(srv.Client(), srv.URL)
	// first is the action's first answer, a question or its result. It leaves no question open.
	first := func(name, raw string, yes bool) (*v1.CallFrontendResponse, error) {
		t.Helper()
		for open := true; open; time.Sleep(time.Millisecond) {
			h.actions.mu.Lock()
			open = len(h.actions.active) > 0
			h.actions.mu.Unlock()
			if ctx.Err() != nil {
				t.Fatal("a question stayed open")
			}
		}
		ctx, stop := context.WithCancel(ctx)
		defer stop()
		s, err := client.InvokeArtifactAction(ctx, connect.NewRequest(&v1.InvokeArtifactActionRequest{
			Path: p.Path, ArtifactId: p.ArtifactID, DocumentId: p.DocumentID, Command: name, ArgsJson: raw, Yes: yes}))
		if err != nil {
			return nil, err
		}
		defer func() { _ = s.Close() }()
		if !s.Receive() {
			return nil, s.Err()
		}
		return s.Msg().GetResult(), nil
	}
	const target = `{"repo":"org/repo","number":7}`

	e.trust(t, p.Path, false)
	if _, err := first("pr.revert", target, true); connect.CodeOf(err) != connect.CodePermissionDenied || ran.Load() != 0 {
		t.Errorf("untrusted: %v, ran %d", err, ran.Load())
	}
	p = e.trust(t, p.Path, true)
	if r, err := first("pr.revert", target, true); err != nil || r.GetAsked() || r.GetDataJson() != `{"number":8}` || ran.Load() != 1 {
		t.Errorf("with yes: %v %v, ran %d", r, err, ran.Load())
	}
	if r, err := first("pr.revert", target, false); err != nil || !r.GetAsked() || ran.Load() != 1 {
		t.Errorf("without yes: %v %v, ran %d", r, err, ran.Load())
	}
	if r, err := first("pr.task", `{"repo":"org/repo","number":7,"kind":"ask","pick":true}`, true); err != nil || !r.GetAsked() || r.GetConfirmation().GetId() == "" {
		t.Errorf("pr.task: %v %v, want its question", r, err)
	}
}

// A plugin page's yes reaches the store as the page said it, and the CLI's --yes does.
func TestPluginPageWithYes(t *testing.T) {
	said := func(want bool) func(context.Context, plugin.FrontendCall) (plugin.FrontendResult, error) {
		return func(_ context.Context, c plugin.FrontendCall) (plugin.FrontendResult, error) {
			if c.Yes != want || c.Approved || c.Command != "pr.merge" {
				t.Errorf("call %+v, want yes = %v", c, want)
			}
			return plugin.FrontendResult{}, nil
		}
	}
	_, surfaces, c := newSurfaceServer(t)
	for _, yes := range []bool{true, false} {
		surfaces.Call = said(yes)
		if _, err := c.CallFrontend(t.Context(), connect.NewRequest(&v1.CallFrontendRequest{Instance: "board", Command: "pr.merge", Interactive: true, Yes: yes})); err != nil {
			t.Fatal(err)
		}
	}

	const key = "demo/main/thread:s-1"
	for _, yes := range []bool{true, false} {
		s := plugintest.NewSurfaces()
		s.Available["demo/main"] = true
		s.Call = said(yes)
		reg := command.NewRegistry()
		if err := command.RegisterPluginSurface(reg, NewPlugin(plugintest.New(bus.New())).WithSurfaces(s), nil); err != nil {
			t.Fatal(err)
		}
		ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
		defer cancel()
		go func() {
			for s.Watches() == 0 && ctx.Err() == nil {
				time.Sleep(time.Millisecond)
			}
			s.Push(plugin.SurfaceUpdate{State: &plugin.SurfaceState{Instance: key, Phase: plugin.PhaseLive}})
			s.Push(plugin.SurfaceUpdate{View: &plugin.SurfaceView{Instance: key, Version: 7, PreferencesID: "b", Frontend: &plugin.FrontendPage{Entry: "ui/index.html"}, Commands: []string{"pr.merge"}}})
		}()
		if _, err := reg.Invoke(ctx, command.Context{Origin: command.OriginCLI}, "plugin.act",
			map[string]string{"plugin": "demo", "view": "main", "thread": "s-1", "invoke": "pr.merge", "args": "{}"}, command.Confirmed(yes)); err != nil {
			t.Fatal(err)
		}
	}
}

// Only the window's credential answers for the user: the window asked them, or it is their own
// terminal. A thread's confirmed, which its --yes sends, answers an ordinary question as a page's
// yes does, and leaves the user's consent asked.
func TestOnlyTheWindowConfirms(t *testing.T) {
	var ran atomic.Int32
	reg := command.NewRegistry()
	run := func(context.Context, command.Context, command.Args) (command.Result, error) {
		ran.Add(1)
		return command.Result{}, nil
	}
	for _, c := range []command.Command{
		{Name: "test.drop", Title: "Drop", Category: "Test", JSON: command.NoJSON, Confirm: "Drop it?", Run: run},
		{Name: "test.enable", Title: "Enable", Category: "Test", JSON: command.NoJSON, Confirm: "Run their code?", Consent: true, Run: run},
	} {
		if err := reg.Register(c); err != nil {
			t.Fatal(err)
		}
	}
	for _, tt := range []struct {
		by      capability.Caller
		command string
		runs    bool
	}{
		{capability.Caller{Window: true}, "test.drop", true},
		{capability.Caller{Window: true}, "test.enable", true},
		{capability.Caller{Agent: true, Thread: "s-1"}, "test.drop", true},
		{capability.Caller{Agent: true, Thread: "s-1"}, "test.enable", false},
		{capability.Caller{Agent: true}, "test.enable", false},
	} {
		t.Run(fmt.Sprintf("%+v %s", tt.by, tt.command), func(t *testing.T) {
			ran.Store(0)
			srv := asIf(t, tt.by, NewCommand(reg).Route())
			c := codefoundryv1connect.NewCommandServiceClient(srv.Client(), srv.URL)
			_, err := c.Invoke(t.Context(), connect.NewRequest(&v1.InvokeCommandRequest{Name: tt.command,
				Context: &v1.UiContext{Origin: v1.CallOrigin_CALL_ORIGIN_CLI}, Confirmed: true}))
			if tt.runs != (err == nil) || tt.runs != (ran.Load() == 1) {
				t.Errorf("err = %v, ran %d, want it to run = %v", err, ran.Load(), tt.runs)
			}
			if !tt.runs && connect.CodeOf(err) != connect.CodeFailedPrecondition {
				t.Errorf("err = %v, want the question", err)
			}
		})
	}
}
