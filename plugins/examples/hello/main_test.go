package main

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/pluginsdk"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
	"github.com/alexwaumann/code-foundry/pluginsdk/plugintest"
)

// The manifest beside the plugin is valid and declares every command it serves.
func TestManifest(t *testing.T) {
	data, err := os.ReadFile("plugin.json")
	if err != nil {
		t.Fatal(err)
	}
	m, warnings, err := pluginsdk.LoadManifest(data)
	if err != nil || len(warnings) > 0 {
		t.Fatalf("plugin.json: %v %v", err, warnings)
	}
	served := plugin().Commands
	for _, c := range m.Commands {
		if served[c.Name] == nil {
			t.Errorf("%s declared but not served", c.Name)
		}
	}
	if len(served) != len(m.Commands) {
		t.Errorf("serves %d commands, declares %d", len(served), len(m.Commands))
	}
	surfaces := plugin().Surfaces
	for _, s := range m.Surfaces {
		if surfaces[s.ID] == nil {
			t.Errorf("surface %s declared but not served", s.ID)
		}
	}
	if len(surfaces) != len(m.Surfaces) {
		t.Errorf("serves %d surfaces, declares %d", len(surfaces), len(m.Surfaces))
	}
}

func TestCommands(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	h := plugintest.Start(t, plugin(), plugintest.Options{
		Name: "hello",
		Invoke: func(_ context.Context, p pluginsdk.InvokeParams) (pluginsdk.InvokeResult, error) {
			if p.Command == "dialog.show" {
				// The user presses the main button, the last one.
				var buttons []pageapi.DialogButton
				if err := json.Unmarshal([]byte(p.Args["buttons"]), &buttons); err != nil || len(buttons) != 3 || p.Args["title"] == "" {
					return pluginsdk.InvokeResult{}, fmt.Errorf("dialog.show %v: %w", p.Args, err)
				}
				return pluginsdk.InvokeResult{CommandResult: pluginsdk.CommandResult{JSON: json.RawMessage(`{"status":"resolved","data":{"button":"` + buttons[2].ID + `"}}`)}}, nil
			}
			if p.Command == "picker.show" {
				// The user picks the second row offered.
				var items []pageapi.PickerItem
				if err := json.Unmarshal([]byte(p.Args["items"]), &items); err != nil || len(items) < 2 {
					return pluginsdk.InvokeResult{}, fmt.Errorf("items %q: %w", p.Args["items"], err)
				}
				return pluginsdk.InvokeResult{CommandResult: pluginsdk.CommandResult{JSON: json.RawMessage(`{"status":"resolved","data":{"item":"` + items[1].ID + `"}}`)}}, nil
			}
			return pluginsdk.InvokeResult{CommandResult: pluginsdk.CommandResult{Message: "to " + p.Context.ThreadID + ": " + p.Args["text"]}}, nil
		},
		Data: []plugintest.Data{plugintest.DataOf(pageapi.ThreadList, pageapi.ThreadFilter{}, pageapi.ThreadListResult{Total: 2})},
	})
	h.WaitFor(5*time.Second, func(h *plugintest.Host) bool { return len(h.Logs()) > 0 })
	if l := h.Logs()[0]; l.Msg != "hello is up" {
		t.Errorf("first log %+v", l)
	}
	tests := []struct {
		cmd  string
		args map[string]string
		uctx pluginsdk.UiContext
		want string
	}{
		{"greet", map[string]string{"name": "Ada"}, pluginsdk.UiContext{}, "Hello, Ada!"},
		{"greet-pr", map[string]string{"pr": "octo/repo#12"}, pluginsdk.UiContext{}, "Hello, octo/repo#12!"},
		{"greet-pick", nil, pluginsdk.UiContext{}, "Hello, Sam!"},
		{"ask", nil, pluginsdk.UiContext{}, "You pressed Hug"},
		{"send", map[string]string{"text": "hi"}, pluginsdk.UiContext{ThreadID: "t-1"}, "sent: to t-1: hi"},
		{"send", map[string]string{"text": "hi", "thread": "t-2"}, pluginsdk.UiContext{ThreadID: "t-1"}, "sent: to t-2: hi"},
		{"recall", nil, pluginsdk.UiContext{}, "nothing remembered yet"},
		{"remember", map[string]string{"word": "swordfish"}, pluginsdk.UiContext{}, "remembered"},
		{"recall", nil, pluginsdk.UiContext{}, "the word is swordfish"},
		{"forget", nil, pluginsdk.UiContext{}, "forgotten"},
		{"recall", nil, pluginsdk.UiContext{}, "nothing remembered yet"},
	}
	for _, tt := range tests {
		res, err := h.Command(ctx, tt.cmd, tt.args, tt.uctx)
		if err != nil || !strings.HasPrefix(res.Message, tt.want) {
			t.Errorf("%s %v = %q, %v; want %q", tt.cmd, tt.args, res.Message, err, tt.want)
		}
	}
	if _, err := h.Command(ctx, "send", map[string]string{"text": "x"}, pluginsdk.UiContext{}); err == nil || !strings.Contains(err.Error(), "no thread") {
		t.Errorf("send without a thread: %v", err)
	}
	for _, l := range h.Logs() {
		if strings.Contains(fmt.Sprint(l.Msg, l.Attrs), "swordfish") {
			t.Errorf("the secret was logged: %+v", l)
		}
	}
	// Init pushed CF_HELLO=1 and watches the thread list's total.
	if envs := h.Environments(); len(envs) != 1 || envs[0].Env["CF_HELLO"] != "1" || envs[0].Scope != nil {
		t.Errorf("environments = %+v", envs)
	}
	threads := func(want string) {
		t.Helper()
		h.WaitFor(5*time.Second, func(h *plugintest.Host) bool {
			res, err := h.Command(ctx, "threads", nil, pluginsdk.UiContext{})
			return err == nil && res.Message == want
		})
		if res, err := h.Command(ctx, "threads", nil, pluginsdk.UiContext{}); err != nil || res.Message != want {
			t.Errorf("threads = %+v, %v; want %q", res, err, want)
		}
	}
	threads("2 threads")
	h.SetData(plugintest.DataOf(pageapi.ThreadList, pageapi.ThreadFilter{}, pageapi.ThreadListResult{Total: 3}))
	threads("3 threads")
	// mark posts a notification about the thread, once per thread, and withdraws it.
	if res, err := h.Command(ctx, "mark", map[string]string{"level": "warning", "reason": "look"}, pluginsdk.UiContext{ThreadID: "t-1"}); err != nil || res.Message != "warning mark on t-1: look (posted, shown)" {
		t.Errorf("mark = %+v, %v", res, err)
	}
	if res, err := h.Command(ctx, "mark", map[string]string{"level": "warning", "reason": "look"}, pluginsdk.UiContext{ThreadID: "t-1"}); err != nil || res.Message != "warning mark on t-1: look (unchanged, shown)" {
		t.Errorf("mark again = %+v, %v", res, err)
	}
	if n, status, ok := h.Notification("mark:t-1"); !ok || status != plugintest.StateShown || n.Thread != "t-1" || n.Level != pluginsdk.NotifyWarning || n.Title != "look" || len(n.Actions) != 1 {
		t.Errorf("notification = %+v %s %v", n, status, ok)
	}
	if res, err := h.Command(ctx, "mark", map[string]string{"level": "none"}, pluginsdk.UiContext{ThreadID: "t-1"}); err != nil || res.Message != "withdrew the mark on t-1" {
		t.Errorf("mark none = %+v, %v", res, err)
	}
	if _, err := h.Command(ctx, "mark", nil, pluginsdk.UiContext{}); err == nil || !strings.Contains(err.Error(), "no thread") {
		t.Errorf("mark without a thread: %v", err)
	}
	if err := h.Shutdown(ctx); err != nil {
		t.Fatal(err)
	}
}

// The demo's page: its actions, its request, and the thread and terminal it opens in tabs.
func TestDemo(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	h := plugintest.Start(t, plugin(), plugintest.Options{
		Name: "hello",
		Invoke: func(context.Context, pluginsdk.InvokeParams) (pluginsdk.InvokeResult, error) {
			return pluginsdk.InvokeResult{CommandResult: pluginsdk.CommandResult{Message: "opened"}}, nil
		},
	})
	const inst = "hello/demo/thread:s-1"
	if err := h.OpenSurface(ctx, inst, "demo", pluginsdk.UiContext{ThreadID: "s-1"}); err != nil {
		t.Fatal(err)
	}
	act := func(action string) {
		t.Helper()
		if err := h.Act(ctx, pluginsdk.SurfaceAct{Instance: inst, Name: action, Context: pluginsdk.UiContext{ThreadID: "s-1"}}); err != nil {
			t.Fatalf("%s: %v", action, err)
		}
	}
	act("click")
	var page struct {
		Model demoModel `json:"model"`
	}
	if raw, ok := h.View(inst); !ok || json.Unmarshal(raw, &page) != nil || page.Model != (demoModel{Thread: "s-1", Clicks: 1}) {
		t.Errorf("after a click: %+v", page)
	}
	act("pin")
	// A fact is a notification: it may come after the action's reply.
	h.WaitFor(10*time.Second, func(h *plugintest.Host) bool { return len(h.Contexts()) > 0 })
	if cs := h.Contexts(); len(cs) != 1 || cs[0].Key != "pinned" || cs[0].Value != true || cs[0].Thread != "s-1" {
		t.Errorf("contexts %+v", cs)
	}
	act("open-assistant")
	act("open-assistant")
	act("open-clock")
	threads, terms := h.PluginThreads(), h.PluginTerminals()
	if len(threads) != 1 || len(terms) != 1 {
		t.Fatalf("%d threads and %d terminals, want one of each", len(threads), len(terms))
	}
	inv := h.Invocations()
	if len(inv) != 3 || inv[0].Command != "thread.open" || inv[0].Args["thread"] != threads[0].ID || inv[2].Command != "terminal.open" || inv[2].Args["terminal"] != terms[0].ID {
		t.Errorf("invocations %+v", inv)
	}
	for input, want := range map[string]string{`{"text":"say hello"}`: "", `{"text":" "}`: "write a message first"} {
		err := h.RequestPage(ctx, pluginsdk.SurfaceRequest{Instance: inst, Version: h.Version(inst), Name: "ask-assistant", Input: json.RawMessage(input)}, nil)
		if (err == nil) != (want == "") || err != nil && !strings.Contains(err.Error(), want) {
			t.Errorf("%s: %v", input, err)
		}
	}
	if s := h.ThreadSends(); len(s) != 1 || s[0].Text != "say hello" {
		t.Errorf("sent %+v", s)
	}
}
