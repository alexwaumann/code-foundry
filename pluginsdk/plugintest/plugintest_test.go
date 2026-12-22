package plugintest_test

import (
	"context"
	"encoding/json"
	"errors"
	"sync/atomic"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/pluginsdk"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
	"github.com/alexwaumann/code-foundry/pluginsdk/plugintest"
)

type surface struct{}

func (surface) Act(context.Context, pluginsdk.SurfaceAct) error { return errors.New("no") }
func (surface) Visibility(bool)                                 {}
func (surface) Close(pluginsdk.CloseReason)                     {}

// Start waits for Init, which sees the preset secrets; OpenSurfaceWith hands
// the plugin its facts; WaitFor also notices state the host never sees.
func TestStartOptionsAndSurfaceFacts(t *testing.T) {
	var initSecret atomic.Value
	var later atomic.Bool
	p := pluginsdk.Plugin{
		Init: func(ctx context.Context, h *pluginsdk.Host) error {
			time.Sleep(50 * time.Millisecond) // Start must wait for this
			v, _, err := h.Secrets().Get(ctx, "token")
			initSecret.Store(v)
			go func() { time.Sleep(30 * time.Millisecond); later.Store(true) }()
			return err
		},
		Surfaces: map[string]pluginsdk.SurfaceFactory{
			"runs": func(_ context.Context, h *pluginsdk.Host, open pluginsdk.SurfaceOpen) (pluginsdk.Surface, error) {
				var pr struct {
					Repo   string `json:"repo"`
					Number int    `json:"number"`
				}
				if err := json.Unmarshal(open.Facts["pr"], &pr); err != nil {
					return nil, err
				}
				return surface{}, h.UpdatePage(open.Instance, pluginsdk.Page{Key: "runs", Title: "Runs", Model: pr.Repo})
			},
		},
	}
	h := plugintest.Start(t, p, plugintest.Options{
		Secrets: map[string]string{"token": "t0k"},
	})
	if initSecret.Load() != "t0k" {
		t.Fatalf("after Start: secret %v", initSecret.Load())
	}
	if h.DataDir() == "" {
		t.Error("no data dir")
	}
	h.WaitFor(2*time.Second, func(*plugintest.Host) bool { return later.Load() })

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	const inst = "test/runs/pr:octo/app#12"
	err := h.OpenSurfaceWith(ctx, pluginsdk.SurfaceOpen{Instance: inst, Surface: "runs",
		Facts: map[string]json.RawMessage{"pr": json.RawMessage(`{"repo":"octo/app","number":12,"url":"https://github.com/octo/app/pull/12"}`)}})
	if err != nil {
		t.Fatal(err)
	}
	if raw, _ := h.View(inst); string(raw) != `{"key":"runs","title":"Runs","model":"octo/app"}` {
		t.Errorf("view %s", raw)
	}
}

// reasonSurface records why it was closed.
type reasonSurface struct{ got chan pluginsdk.CloseReason }

func (reasonSurface) Act(context.Context, pluginsdk.SurfaceAct) error { return nil }
func (reasonSurface) Visibility(bool)                                 {}
func (s reasonSurface) Close(r pluginsdk.CloseReason)                 { s.got <- r }

// Surface.Close gets the host's reason; the SDK closes the rest with shutdown.
func TestCloseReasons(t *testing.T) {
	got := make(chan pluginsdk.CloseReason, 8)
	p := pluginsdk.Plugin{Surfaces: map[string]pluginsdk.SurfaceFactory{
		"s": func(_ context.Context, h *pluginsdk.Host, open pluginsdk.SurfaceOpen) (pluginsdk.Surface, error) {
			return reasonSurface{got: got}, h.UpdatePage(open.Instance, pluginsdk.Page{Key: "s", Title: "S"})
		},
	}}
	h := plugintest.Start(t, p, plugintest.Options{})
	for _, tt := range []struct {
		inst  string
		close func(string) error
		want  pluginsdk.CloseReason
	}{
		{"p/s/thread:a", h.CloseSurface, pluginsdk.CloseIdle},
		{"p/s/thread:b", func(i string) error { return h.CloseSurfaceFor(i, pluginsdk.CloseContextGone) }, pluginsdk.CloseContextGone},
		{"p/s/thread:c", func(i string) error { return h.CloseSurfaceFor(i, pluginsdk.CloseUnavailable) }, pluginsdk.CloseUnavailable},
	} {
		if err := h.OpenSurface(context.Background(), tt.inst, "s", pluginsdk.UiContext{}); err != nil {
			t.Fatal(err)
		}
		if err := tt.close(tt.inst); err != nil {
			t.Fatal(err)
		}
		select {
		case r := <-got:
			if r != tt.want {
				t.Errorf("%s: closed for %q, want %q", tt.inst, r, tt.want)
			}
		case <-time.After(5 * time.Second):
			t.Fatalf("%s: not closed", tt.inst)
		}
	}
}

// A secret the user saves or deletes reaches the plugin as secret/changed.
func TestSecretChangesNotify(t *testing.T) {
	got := make(chan pluginsdk.SecretChanged, 1)
	p := pluginsdk.Plugin{OnSecretChanged: func(_ context.Context, _ *pluginsdk.Host, c pluginsdk.SecretChanged) { got <- c }}
	h := plugintest.Start(t, p, plugintest.Options{Secrets: map[string]string{"token": "t0k"}})
	for _, tt := range []struct {
		do   func() error
		want pluginsdk.SecretChanged
	}{
		{func() error { return h.SetSecret("token", "n3w") }, pluginsdk.SecretChanged{Key: "token"}},
		{func() error { return h.DeleteSecret("token") }, pluginsdk.SecretChanged{Key: "token", Deleted: true}},
	} {
		if err := tt.do(); err != nil {
			t.Fatal(err)
		}
		select {
		case c := <-got:
			if c != tt.want {
				t.Errorf("got %+v, want %+v", c, tt.want)
			}
		case <-time.After(5 * time.Second):
			t.Fatal("no secret/changed")
		}
	}
	if _, ok := h.Secret("token"); ok {
		t.Error("still stored")
	}
}

// The typed SetContext helpers send the same context/set as SetContext.
func TestTypedSetContext(t *testing.T) {
	var h *plugintest.Host
	p := pluginsdk.Plugin{Init: func(_ context.Context, ph *pluginsdk.Host) error {
		for _, err := range []error{
			ph.SetContextBool("on", true),
			ph.SetContextString("stage", "deploy", pluginsdk.ForThread("s-1")),
			ph.SetContextInt("failed", 2, pluginsdk.ForProject("p-1")),
			ph.SetContextStrings("jobs", nil),
			ph.ClearContext("on"),
		} {
			if err != nil {
				return err
			}
		}
		return nil
	}}
	h = plugintest.Start(t, p, plugintest.Options{})
	h.WaitFor(2*time.Second, func(h *plugintest.Host) bool { return len(h.Contexts()) == 5 })
	got, _ := json.Marshal(h.Contexts())
	want := `[{"key":"on","value":true},{"key":"stage","value":"deploy","thread":"s-1"},{"key":"failed","value":2,"project":"p-1"},` +
		`{"key":"jobs","value":[]},{"key":"on","value":null}]`
	if string(got) != want {
		t.Errorf("contexts\n%s\nwant\n%s", got, want)
	}
}

func TestCompanion(t *testing.T) {
	const instance = "demo/activity/thread:s-1"
	hosts := make(chan *pluginsdk.Host, 1)
	p := pluginsdk.Plugin{Surfaces: map[string]pluginsdk.SurfaceFactory{
		"activity": func(_ context.Context, h *pluginsdk.Host, _ pluginsdk.SurfaceOpen) (pluginsdk.Surface, error) {
			hosts <- h
			return surface{}, nil
		},
	}}
	h := plugintest.Start(t, p, plugintest.Options{
		Companion: func(_ context.Context, p pluginsdk.CompanionParams) (pageapi.CompanionState, error) {
			if p.Instance != instance || p.Op != pluginsdk.CompanionOpen || p.Task != "review" {
				t.Errorf("unexpected companion request: %+v", p)
			}
			return pageapi.CompanionState{State: "open"}, nil
		},
	})
	if err := h.OpenSurface(t.Context(), instance, "activity", pluginsdk.UiContext{ThreadID: "s-1"}); err != nil {
		t.Fatal(err)
	}
	host := <-hosts
	if state, err := host.Companion(t.Context(), instance, pluginsdk.CompanionOpen, "review"); err != nil || state.State != "open" {
		t.Fatal(state, err)
	}
	if _, err := host.Companion(t.Context(), instance, "erase", "review"); pluginsdk.ErrorCode(err) != pluginsdk.CodeInvalidParams {
		t.Errorf("unknown operation: %v", err)
	}
}
