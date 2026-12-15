package api

import (
	"context"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/plugin/plugintest"
)

// revertCommand asks before every run, and counts them.
func revertCommand(ran *atomic.Int32) command.Command {
	return command.Command{
		Name: "pr.revert", Title: "Revert", Category: "Test", Confirm: "Revert #{number}?", BindConfirm: "digest",
		Args: []command.ArgSpec{{Name: "repo-slug", Type: command.String}, {Name: "number", Type: command.Int}, {Name: "digest", Type: command.String}},
		Run: func(context.Context, command.Context, command.Args) (command.Result, error) {
			ran.Add(1)
			return command.Result{JSON: map[string]any{"number": 8}}, nil
		},
	}
}

// cf.run in a trusted page and a plugin's button in the window are commands the window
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
		{"a plugin's button", &v1.UiContext{Origin: v1.CallOrigin_CALL_ORIGIN_PLUGIN}, true, true},
		{"a plugin's button without it", &v1.UiContext{Origin: v1.CallOrigin_CALL_ORIGIN_PLUGIN}, false, false},
		{"no context", nil, true, false},
	} {
		t.Run(tt.name, func(t *testing.T) {
			ran.Store(0)
			_, err := h.Invoke(t.Context(), connect.NewRequest(&v1.InvokeCommandRequest{Name: "pr.revert",
				Args: map[string]string{"repo-slug": "org/repo", "number": "7"}, Context: tt.ctx, Yes: tt.yes}))
			if tt.runs != (err == nil) || tt.runs != (ran.Load() == 1) {
				t.Errorf("err = %v, ran %d, want it to run = %v", err, ran.Load(), tt.runs)
			}
			if !tt.runs && connect.CodeOf(err) != connect.CodeFailedPrecondition {
				t.Errorf("err = %v, want the question", err)
			}
		})
	}
}

// A self-contained page's yes runs a command that asks, once the page is trusted. Where its
// link leads and which thread gets its work are asked still.
func TestArtifactActionWithYes(t *testing.T) {
	e := newPageEnv(t)
	ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
	defer cancel()
	p := e.artifact(t, "activity.html", "<!-- cf:artifact -->activity")
	var ran atomic.Int32
	reg := command.NewRegistry()
	if err := reg.Register(revertCommand(&ran)); err != nil {
		t.Fatal(err)
	}
	h := NewPage(e.store, e.root, nil).WithArtifactActions(actionsOver(t, reg, &linkGitHub{}))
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
	for name, raw := range map[string]string{
		"pr.thread.ask": target,
		"pr.link.open":  `{"repo":"org/repo","number":7,"url":"` + checkLink + `"}`,
	} {
		if r, err := first(name, raw, true); err != nil || !r.GetAsked() || r.GetConfirmation().GetId() == "" {
			t.Errorf("%s: %v %v, want its question", name, r, err)
		}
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
		if err := command.RegisterPluginSurface(reg, NewPlugin(plugintest.New(bus.New())).WithSurfaces(s)); err != nil {
			t.Fatal(err)
		}
		ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
		defer cancel()
		go func() {
			for s.Watches() == 0 && ctx.Err() == nil {
				time.Sleep(time.Millisecond)
			}
			s.Push(plugin.SurfaceUpdate{State: &plugin.SurfaceState{Instance: key, Phase: plugin.PhaseLive}})
			s.Push(plugin.SurfaceUpdate{View: &plugin.SurfaceView{Instance: key, Version: 7, PreferencesID: "b", Frontend: &plugin.FrontendPage{Entry: "ui/index.html", Commands: []string{"pr.merge"}}}})
		}()
		if _, err := reg.Invoke(ctx, command.Context{Origin: command.OriginCLI}, "plugin.act",
			map[string]string{"name": "demo", "surface": "main", "thread": "s-1", "invoke": "pr.merge", "args": "{}"}, command.Confirmed(yes)); err != nil {
			t.Fatal(err)
		}
	}
}

// plugin.act and the window learn of a button's own yes.
func TestSurfaceElementsCarryYes(t *testing.T) {
	_, surfaces, c := newSurfaceServer(t)
	surfaces.Available["hello/main"] = true
	surfaces.Elements = []plugin.SurfaceElement{{Key: "now", Kind: "command", Action: "pr.merge", Yes: true}, {Key: "merge", Kind: "command", Action: "pr.merge"}}
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	go func() {
		for surfaces.Watches() == 0 && ctx.Err() == nil {
			time.Sleep(time.Millisecond)
		}
		key := "hello/main/thread:s-1"
		surfaces.Push(plugin.SurfaceUpdate{State: &plugin.SurfaceState{Instance: key, Phase: plugin.PhaseLive}})
		surfaces.Push(plugin.SurfaceUpdate{View: &plugin.SurfaceView{Instance: key, Version: 1, JSON: []byte(`{"nodes":[]}`)}})
	}()
	res, err := c.GetSurface(ctx, connect.NewRequest(&v1.GetSurfaceRequest{Ref: helloRef}))
	if err != nil {
		t.Fatal(err)
	}
	if els := res.Msg.GetElements(); len(els) != 2 || !els[0].GetYes() || els[1].GetYes() {
		t.Errorf("elements %v", els)
	}
}
