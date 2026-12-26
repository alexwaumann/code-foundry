package api

import (
	"context"
	"fmt"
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

// What a plugin asks the user in the window is a command the window invokes, and the plugin's
// yes answers it. A page's yes is its act's (TestAPageActs, TestAPageRunsAPluginsCommand).
func TestInvokeWithYes(t *testing.T) {
	var ran atomic.Int32
	reg := command.NewRegistry()
	if err := reg.Register(revertCommand(&ran)); err != nil {
		t.Fatal(err)
	}
	h := NewCommand(reg)
	for _, tt := range []struct {
		name string
		ctx  *v1.UiContext
		yes  bool
		runs bool
	}{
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

// A plugin page's yes reaches the store as the page said it, and the CLI's --yes does.
func TestPluginPageWithYes(t *testing.T) {
	heard := 0
	said := func(want bool) func(context.Context, plugin.FrontendCall) (plugin.FrontendResult, error) {
		return func(_ context.Context, c plugin.FrontendCall) (plugin.FrontendResult, error) {
			heard++
			if c.Yes != want || c.Approved || c.Command != "pr.merge" {
				t.Errorf("call %+v, want yes = %v", c, want)
			}
			return plugin.FrontendResult{}, nil
		}
	}
	h, surfaces, _ := newSurfaceServer(t)
	cmd := NewCommand(command.NewRegistry()).WithPageReads(NewPage(nil, "", nil).WithPlugins(h))
	window := capability.WithCaller(t.Context(), capability.Caller{Window: true})
	for _, yes := range []bool{true, false} {
		surfaces.Call = said(yes)
		req := &v1.InvokeCommandRequest{Name: "pr.merge", Page: pluginRef("board", "b", 1), ArgsJson: "{}", Gesture: true, Yes: yes}
		if _, err := cmd.Invoke(window, connect.NewRequest(req)); err != nil {
			t.Fatal(err)
		}
	}
	if heard != 2 {
		t.Fatalf("the store heard %d of the page's two acts", heard)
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
