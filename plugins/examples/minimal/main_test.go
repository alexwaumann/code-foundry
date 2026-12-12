package main

import (
	"context"
	"encoding/json"
	"os"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/pluginsdk"
	"github.com/alexwaumann/code-foundry/pluginsdk/plugintest"
)

// plugin.json is valid, has main.go's version and declares exactly what the plugin
// serves.
func TestManifest(t *testing.T) {
	data, err := os.ReadFile("plugin.json")
	if err != nil {
		t.Fatal(err)
	}
	m, warnings, err := pluginsdk.LoadManifest(data)
	if err != nil || len(warnings) > 0 {
		t.Fatalf("plugin.json: %v %v", err, warnings)
	}
	if m.Version != version {
		t.Errorf("plugin.json says version %s, main.go %s: bump both", m.Version, version)
	}
	p := plugin()
	for _, c := range m.Commands {
		if p.Commands[c.Name] == nil {
			t.Errorf("command %s is declared but not served", c.Name)
		}
	}
	for _, s := range m.Surfaces {
		if p.Surfaces[s.ID] == nil {
			t.Errorf("surface %s is declared but not served", s.ID)
		}
	}
	if len(p.Commands) != len(m.Commands) || len(p.Surfaces) != len(m.Surfaces) {
		t.Errorf("serves %d commands and %d surfaces, declares %d and %d", len(p.Commands), len(p.Surfaces), len(m.Commands), len(m.Surfaces))
	}
}

func TestHello(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	h := plugintest.Start(t, plugin(), plugintest.Options{Name: "minimal"})
	for _, tt := range []struct{ name, want string }{{"Ada", "Hello, Ada!"}, {"world", "Hello, world!"}} {
		res, err := h.Command(ctx, "hello", map[string]string{"name": tt.name}, pluginsdk.UiContext{})
		if err != nil || res.Message != tt.want {
			t.Errorf("hello %s = %q, %v; want %q", tt.name, res.Message, err, tt.want)
		}
	}
}

func TestStatusSurface(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	h := plugintest.Start(t, plugin(), plugintest.Options{Name: "minimal"})
	const inst = "minimal/status/thread:s-1"
	if err := h.OpenSurface(ctx, inst, "status", pluginsdk.UiContext{ThreadID: "s-1"}); err != nil {
		t.Fatal(err)
	}
	count := func() int {
		t.Helper()
		raw, ok := h.View(inst)
		if !ok {
			t.Fatal("no page")
		}
		var p struct {
			Model   statusModel            `json:"model"`
			Actions []pluginsdk.PageAction `json:"actions"`
		}
		if err := json.Unmarshal(raw, &p); err != nil {
			t.Fatal(err)
		}
		if p.Model.Thread != "s-1" || len(p.Actions) == 0 || p.Actions[0].Key != "count" || (len(p.Actions) == 2) != (p.Model.Count > 0) {
			t.Fatalf("unexpected page %s", raw)
		}
		return p.Model.Count
	}
	if got := count(); got != 0 {
		t.Fatalf("count = %d, want 0", got)
	}
	for _, tt := range []struct {
		action string
		want   int
	}{{"count", 1}, {"count", 2}, {"reset", 0}} {
		if err := h.Act(ctx, pluginsdk.SurfaceAct{Instance: inst, Kind: pluginsdk.ActClick, Action: tt.action}); err != nil {
			t.Fatal(err)
		}
		if got := count(); got != tt.want {
			t.Errorf("after %s: count = %d, want %d", tt.action, got, tt.want)
		}
	}
	req := pluginsdk.PageRequest{Instance: inst, Version: h.Version(inst), Name: "set-count", Input: json.RawMessage(`{"count":42}`)}
	var result struct {
		Previous int `json:"previous"`
	}
	if err := h.RequestPage(ctx, req, &result); err != nil || count() != 42 || result.Previous != 0 {
		t.Fatal(result, err)
	}
	if err := h.RequestPage(ctx, req, &result); err == nil {
		t.Fatal("stale request")
	}
	req.Version = 0
	for _, input := range []string{`{}`, `{"count":null}`, `{"count":-1}`, `{"count":1.1}`, `{"count":2,"extra":true}`} {
		req.Input = json.RawMessage(input)
		if err := h.RequestPage(ctx, req, &result); err == nil || count() != 42 {
			t.Fatalf("accepted %s", input)
		}
	}
	req.Input = json.RawMessage(`{"count":0}`)
	if err := h.RequestPage(ctx, req, &result); err != nil || count() != 0 || result.Previous != 42 {
		t.Fatal(result, err)
	}
	if err := h.Act(ctx, pluginsdk.SurfaceAct{Instance: inst, Kind: pluginsdk.ActClick, Action: "nope"}); err == nil {
		t.Error("an unknown action was accepted")
	}
}
