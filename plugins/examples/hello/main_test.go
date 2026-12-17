package main

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/pluginsdk"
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
		Invoke: func(_ context.Context, p pluginsdk.InvokeParams) (pluginsdk.CommandResult, error) {
			return pluginsdk.CommandResult{Message: "to " + p.Context.ThreadID + ": " + p.Args["text"]}, nil
		},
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
	// Init pushed CF_HELLO=1 and subscribed to the thread list.
	if envs := h.Environments(); len(envs) != 1 || envs[0].Env["CF_HELLO"] != "1" || envs[0].Scope == nil || !envs[0].Scope.NoProject {
		t.Errorf("environments = %+v", envs)
	}
	if subs := h.Subscriptions(); len(subs) != 1 || len(subs[0]) != 1 || subs[0][0] != "threads" {
		t.Errorf("subscriptions = %v", subs)
	}
	for _, ev := range []string{`{"threadList":{"snapshot":{}}}`, `{"threadList":{"updated":{"id":"s-1"}},"seq":"4"}`} {
		if err := h.Event(pluginsdk.Event{Subscription: "sub-1", Event: json.RawMessage(ev)}); err != nil {
			t.Fatal(err)
		}
	}
	// The plugin counts, answers the command, then logs: wait on the log line, which
	// comes last, before checking either.
	logged := func(h *plugintest.Host) bool {
		return slices.ContainsFunc(h.Logs(), func(l pluginsdk.LogParams) bool { return l.Msg == "event" && l.Attrs["kind"] == "threadList.updated" })
	}
	h.WaitFor(5*time.Second, logged)
	if !logged(h) {
		t.Errorf("no event logged: %+v", h.Logs())
	}
	if res, err := h.Command(ctx, "events", nil, pluginsdk.UiContext{}); err != nil || res.Message != "2 thread list events" {
		t.Errorf("events = %+v, %v", res, err)
	}
	// mark posts a notification about the thread, once per thread, and withdraws it.
	if res, err := h.Command(ctx, "mark", map[string]string{"level": "warning", "reason": "look"}, pluginsdk.UiContext{ThreadID: "t-1"}); err != nil || res.Message != "warning mark on t-1: look (posted, shown)" {
		t.Errorf("mark = %+v, %v", res, err)
	}
	if res, err := h.Command(ctx, "mark", map[string]string{"level": "warning", "reason": "look"}, pluginsdk.UiContext{ThreadID: "t-1"}); err != nil || res.Message != "warning mark on t-1: look (unchanged, shown)" {
		t.Errorf("mark again = %+v, %v", res, err)
	}
	if n, status, ok := h.Notification("mark:t-1"); !ok || status != plugintest.StatusShown || n.ThreadID != "t-1" || n.Level != pluginsdk.NotifyWarning || n.Title != "look" || len(n.Actions) != 1 {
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
		Invoke: func(context.Context, pluginsdk.InvokeParams) (pluginsdk.CommandResult, error) {
			return pluginsdk.CommandResult{Message: "opened"}, nil
		},
	})
	const inst = "hello/demo/thread:s-1"
	if err := h.OpenSurface(ctx, inst, "demo", pluginsdk.UiContext{ThreadID: "s-1"}); err != nil {
		t.Fatal(err)
	}
	act := func(action string) {
		t.Helper()
		if err := h.Act(ctx, pluginsdk.SurfaceAct{Instance: inst, Action: action, Context: pluginsdk.UiContext{ThreadID: "s-1"}}); err != nil {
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
	if cs := h.Contexts(); len(cs) != 1 || cs[0].Key != "pinned" || cs[0].Value != true || cs[0].ThreadID != "s-1" {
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
	if len(inv) != 3 || inv[0].Command != "thread.open" || inv[0].Args["id"] != threads[0].ThreadID || inv[2].Command != "ui.focus.terminal" || inv[2].Args["id"] != terms[0].TerminalID {
		t.Errorf("invocations %+v", inv)
	}
	for input, want := range map[string]string{`{"text":"say hello"}`: "", `{"text":" "}`: "write a message first"} {
		err := h.RequestPage(ctx, pluginsdk.PageRequest{Instance: inst, Version: h.Version(inst), Name: "ask-assistant", Input: json.RawMessage(input)}, nil)
		if (err == nil) != (want == "") || err != nil && !strings.Contains(err.Error(), want) {
			t.Errorf("%s: %v", input, err)
		}
	}
	if s := h.ThreadSends(); len(s) != 1 || s[0].Text != "say hello" {
		t.Errorf("sent %+v", s)
	}
}
