package main

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"sync"

	"github.com/alexwaumann/code-foundry/pluginsdk"
)

// demo is one open instance of the demo surface: the tab of one thread. The page (ui/) owns
// its markup; the backend publishes a model and what can be done now.
type demo struct {
	h    *pluginsdk.Host
	own  *owned
	open pluginsdk.SurfaceOpen

	mu     sync.Mutex
	clicks int
}

type demoModel struct {
	Thread string `json:"thread"`
	Clicks int    `json:"clicks"`
}

func demoFactory(own *owned) pluginsdk.SurfaceFactory {
	return func(ctx context.Context, h *pluginsdk.Host, open pluginsdk.SurfaceOpen) (pluginsdk.Surface, error) {
		d := &demo{h: h, own: own, open: open}
		return d, d.render(ctx)
	}
}

func (d *demo) render(ctx context.Context) error {
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.h.UpdatePage(ctx, d.open.Instance, pluginsdk.Page{
		Key: "demo", Title: "Hello Demo",
		Summary: fmt.Sprintf("Clicked %d times", d.clicks),
		Model:   demoModel{Thread: d.open.Context.ThreadID, Clicks: d.clicks},
		// Actions take no input, so the CLI and the Details view can offer them too.
		Actions: []pluginsdk.PageAction{
			{Name: "click", Label: "Click me"},
			{Name: "pin", Label: "Pin to this thread"},
			{Name: "unpin", Label: "Unpin"},
			{Name: "open-assistant", Label: "Open the assistant"},
			{Name: "open-clock", Label: "Open the clock"},
		},
		// A request takes an object and answers only the page that asked.
		Requests: []pluginsdk.PageRequest{{Name: "ask-assistant"}},
	})
}

// Act runs one of the page's actions.
func (d *demo) Act(ctx context.Context, act pluginsdk.SurfaceAct) error {
	switch act.Name {
	case "click":
		d.mu.Lock()
		d.clicks++
		d.mu.Unlock()
	case "pin", "unpin":
		// The fact hello.pinned makes the Hello Pinned surface available on this thread.
		return d.h.SetContext(ctx, pluginsdk.ContextParams{Key: "pinned", Value: act.Name == "pin", Thread: d.open.Context.ThreadID})
	case "open-assistant":
		return d.own.openAssistant(ctx, d.h, act.Context)
	case "open-clock":
		return d.own.openShell(ctx, d.h, act.Context)
	default:
		return fmt.Errorf("unknown action %q", act.Name)
	}
	return d.render(ctx)
}

// Request sends what the user typed to the assistant.
func (d *demo) Request(ctx context.Context, req pluginsdk.SurfaceRequest) (any, error) {
	if req.Name != "ask-assistant" {
		return nil, fmt.Errorf("unknown request %q", req.Name)
	}
	input, err := pluginsdk.DecodePageInput[struct {
		Text string `json:"text"`
	}](req)
	if err != nil {
		return nil, err
	}
	if strings.TrimSpace(input.Text) == "" {
		return nil, errors.New("write a message first")
	}
	return map[string]string{"assistant": assistantTitle}, d.own.ask(ctx, d.h, input.Text)
}

// Visibility says whether anyone is looking; a plugin that polls pauses while hidden.
func (d *demo) Visibility(bool) {}

// Close ends the instance: stop its goroutines here.
func (d *demo) Close(pluginsdk.CloseReason) {}

// note serves a surface whose page shows one sentence: hello's two surfaces that exist to
// show a when clause.
func note(title, text string) pluginsdk.SurfaceFactory {
	return func(ctx context.Context, h *pluginsdk.Host, open pluginsdk.SurfaceOpen) (pluginsdk.Surface, error) {
		return static{}, h.UpdatePage(ctx, open.Instance, pluginsdk.Page{
			Key: "note", Title: title, Summary: text, Model: map[string]string{"title": title, "text": text},
		})
	}
}

// static is a surface with nothing to act on.
type static struct{}

func (static) Act(_ context.Context, act pluginsdk.SurfaceAct) error {
	return fmt.Errorf("unknown action %q", act.Name)
}
func (static) Visibility(bool)             {}
func (static) Close(pluginsdk.CloseReason) {}
