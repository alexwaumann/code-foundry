// Command minimal is the smallest complete Code Foundry plugin: one command
// (`code-foundry plugin minimal hello Ada`) and one surface, a tab per
// thread with a counter. plugin.json beside it declares both. `code-foundry plugin new`
// starts a plugin from this directory.
package main

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"sync"
	"time"

	"github.com/alexwaumann/code-foundry/pluginsdk"
)

// version is plugin.json's version, for the view; TestManifest checks the two agree, so
// a release bumps both.
const version = "0.1.0"

func main() {
	if err := pluginsdk.Serve(plugin()); err != nil {
		fmt.Fprintln(os.Stderr, "minimal:", err)
		os.Exit(1)
	}
}

// plugin serves everything plugin.json declares: its commands by name and its surfaces
// by id.
func plugin() pluginsdk.Plugin {
	return pluginsdk.Plugin{
		Init: func(_ context.Context, h *pluginsdk.Host) error {
			h.Log().Info("minimal is up", "version", version, "host", h.HostVersion(), "dev", h.Dev())
			return nil
		},
		Commands: map[string]pluginsdk.CommandFunc{"hello": hello},
		Surfaces: map[string]pluginsdk.SurfaceFactory{"status": newStatus},
	}
}

// hello answers with a greeting: Message for people, JSON for --json.
func hello(_ context.Context, h *pluginsdk.Host, req pluginsdk.CommandRequest) (pluginsdk.CommandResult, error) {
	greeting := "Hello, " + req.Arg("name") + "!"
	h.Log().Debug("greeting", "name", req.Arg("name"))
	js, err := json.Marshal(map[string]string{"greeting": greeting})
	if err != nil {
		return pluginsdk.CommandResult{}, err
	}
	return pluginsdk.CommandResult{Message: greeting, JSON: js}, nil
}

// status is one open instance of the status surface: the tab of one thread. The host
// opens it when someone first looks and closes it 10 minutes after the last one left
// (at once when the thread is archived or removed).
type status struct {
	h      *pluginsdk.Host
	open   pluginsdk.SurfaceOpen
	opened time.Time

	mu    sync.Mutex
	count int
}

func newStatus(ctx context.Context, h *pluginsdk.Host, open pluginsdk.SurfaceOpen) (pluginsdk.Surface, error) {
	s := &status{h: h, open: open, opened: time.Now()}
	return s, s.render(ctx)
}

// The page owns its markup, and reads what Code Foundry knows by itself (the thread's name in
// ui/app.js). The backend publishes only what it adds, and which thread the tab is of.
type statusModel struct {
	Thread string    `json:"thread,omitempty"`
	Opened time.Time `json:"opened"`
	Count  int       `json:"count"`
}

func (s *status) render(ctx context.Context) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	requests := []pluginsdk.PageRequest{{Name: "set-count"}}
	actions := []pluginsdk.PageAction{{Name: "count", Label: "Count"}}
	if s.count > 0 {
		actions = append(actions, pluginsdk.PageAction{Name: "reset", Label: "Reset"})
	}
	return s.h.UpdatePage(ctx, s.open.Instance, pluginsdk.Page{
		Key: "status", Title: "Minimal",
		Summary: fmt.Sprintf("Count is %d", s.count),
		Model:   statusModel{Thread: s.open.Context.ThreadID, Opened: s.opened, Count: s.count},
		Actions: actions, Requests: requests,
	})
}

// Act handles the view's events: the buttons' event names.
func (s *status) Act(ctx context.Context, act pluginsdk.SurfaceAct) error {
	s.mu.Lock()
	switch act.Name {
	case "count":
		s.count++
	case "reset":
		s.count = 0
	default:
		s.mu.Unlock()
		return fmt.Errorf("unknown action %q", act.Name)
	}
	s.mu.Unlock()
	return s.render(ctx)
}

// Request accepts an explicit value from the form. A pointer distinguishes
// zero from missing input. The response goes only to the caller, while the
// updated model reaches everyone looking at this instance.
func (s *status) Request(ctx context.Context, req pluginsdk.SurfaceRequest) (any, error) {
	if req.Name != "set-count" {
		return nil, fmt.Errorf("unknown request %q", req.Name)
	}
	input, err := pluginsdk.DecodePageInput[struct {
		Count *int `json:"count"`
	}](req)
	if err != nil {
		return nil, err
	}
	if input.Count == nil || *input.Count < 0 || *input.Count > 999999 {
		return nil, fmt.Errorf("enter a count from 0 to 999999")
	}
	s.mu.Lock()
	previous := s.count
	s.count = *input.Count
	s.mu.Unlock()
	return map[string]int{"previous": previous}, s.render(ctx)
}

// Visibility says whether anyone is looking; a plugin that polls pauses while hidden.
func (s *status) Visibility(bool) {}

// Close ends the instance: stop its goroutines here.
func (s *status) Close(pluginsdk.CloseReason) {}
