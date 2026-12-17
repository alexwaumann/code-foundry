// Command hello is the example Code Foundry plugin with a Go backend (plugin.json beside
// it). It shows what a backend is for, with one small page on top (page.go, ui/): commands
// with args and context, a host command run on the user's behalf, the Keychain, logging, a
// context fact that makes a surface available, an event subscription, notifications, the
// session environment, a Claude thread and a terminal of its own that open in tabs
// (owned.go), and a wake source agents subscribe to (wakes.go). A plugin that only reads and
// shows data needs no backend: see checklist, pulse and reader.
//
// Build it with `make plugins`, then link it for development:
//
//	code-foundry plugin dev plugins/examples/hello
//	code-foundry plugin hello greet Ada
//	code-foundry plugin hello send "hi" --context-thread <thread id>
//	code-foundry plugin hello remember swordfish && code-foundry plugin hello recall
//	code-foundry plugin hello mark --context-thread <thread id> --level warning --reason "look here"
//	code-foundry plugin surface hello demo --context-thread <thread id>
//	code-foundry plugin act hello demo click --context-thread <thread id>
//	code-foundry plugin hello read-shell
//	code-foundry thread subscribe --plugin hello/tick --arg every=2s --id <thread id>
//	code-foundry plugin hello fire-tick
package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strconv"
	"sync/atomic"

	"github.com/alexwaumann/code-foundry/pluginsdk"
)

// wordKey is the secret the remember command keeps.
const wordKey = "word"

func main() {
	if err := pluginsdk.Serve(plugin()); err != nil {
		fmt.Fprintln(os.Stderr, "hello:", err)
		os.Exit(1)
	}
}

func plugin() pluginsdk.Plugin {
	var events atomic.Int64
	own := &owned{}
	ticks := newTicker()
	return pluginsdk.Plugin{
		OnWakeSubscribed:   func(_ context.Context, h *pluginsdk.Host, s pluginsdk.WakeSubscription) { ticks.subscribed(h, s) },
		OnWakeUnsubscribed: func(_ context.Context, h *pluginsdk.Host, u pluginsdk.WakeUnsubscribed) { ticks.unsubscribed(h, u) },
		// After a start's replay: hello keeps its ticks in memory, so there is nothing saved
		// to prune; a plugin that saves subscriptions drops those not replayed here.
		OnWakeArmed: func(_ context.Context, h *pluginsdk.Host, count int) {
			h.Log().Info("wake subscriptions replayed", "count", count)
		},
		Init: func(ctx context.Context, h *pluginsdk.Host) error {
			h.Log().Info("hello is up", "host", h.HostVersion(), "data_dir", h.DataDir(), "dev", h.Dev())
			// Every new Claude thread gets CF_HELLO=1 while hello is enabled.
			res, err := h.SetEnvironment(ctx, pluginsdk.Environment{Env: map[string]string{"CF_HELLO": "1"}, Scope: &pluginsdk.EnvironmentScope{NoProject: true}})
			if err != nil {
				return fmt.Errorf("session environment: %w", err)
			}
			for _, is := range res.Issues {
				h.Log().Warn("session environment issue", "issue", is)
			}
			sub, err := h.Subscribe(ctx, "threads")
			if err != nil {
				return fmt.Errorf("subscribe: %w", err)
			}
			h.Log().Info("subscribed to the thread list", "subscription", sub)
			return nil
		},
		OnEvent: func(_ context.Context, h *pluginsdk.Host, ev pluginsdk.Event) {
			// The first events, then every 100th: enough to see them in the log.
			if n := events.Add(1); n <= 10 || n%100 == 0 {
				h.Log().Info("event", "n", n, "snapshot", ev.Snapshot, "kind", eventKind(ev.Event))
			}
		},
		Commands: map[string]pluginsdk.CommandFunc{
			"greet":      greet,
			"send":       send,
			"remember":   remember,
			"recall":     recall,
			"forget":     forget,
			"unpin":      unpin,
			"mark":       mark,
			"open":       openDemo,
			"read-shell": own.readShell,
			"fire-tick":  ticks.fireTick,
			"events": func(context.Context, *pluginsdk.Host, pluginsdk.CommandRequest) (pluginsdk.CommandResult, error) {
				n := events.Load()
				js, _ := json.Marshal(map[string]int64{"events": n})
				return pluginsdk.CommandResult{Message: strconv.FormatInt(n, 10) + " thread list events", JSON: js}, nil
			},
		},
		Surfaces: map[string]pluginsdk.SurfaceFactory{
			"demo":   demoFactory(own),
			"pinned": note("Hello Pinned", "The demo's Pin button set the fact hello.pinned on this thread, which this surface's when clause reads."),
			"checks": note("Actions Checks", "This pull request has a GitHub Actions check, which this surface's when clause asks for."),
		},
		Shutdown: func(_ context.Context, h *pluginsdk.Host) {
			ticks.stop()
			h.Log().Info("hello is stopping")
		},
	}
}

func greet(_ context.Context, h *pluginsdk.Host, req pluginsdk.CommandRequest) (pluginsdk.CommandResult, error) {
	name := req.Arg("name")
	h.Log().Debug("greeting", "name", name)
	js, _ := json.Marshal(map[string]string{"greeting": "Hello, " + name + "!"})
	return pluginsdk.CommandResult{Message: "Hello, " + name + "!", JSON: js}, nil
}

// threadArg is a command's thread arg, else the thread it was run in.
func threadArg(req pluginsdk.CommandRequest) (string, error) {
	if t := req.Arg("thread"); t != "" {
		return t, nil
	}
	if req.Context.ThreadID == "" {
		return "", errors.New("no thread: run it from a thread, or pass --thread <id>")
	}
	return req.Context.ThreadID, nil
}

// send asks the host to run thread.send in the thread the command was invoked for.
func send(ctx context.Context, h *pluginsdk.Host, req pluginsdk.CommandRequest) (pluginsdk.CommandResult, error) {
	id, err := threadArg(req)
	if err != nil {
		return pluginsdk.CommandResult{}, err
	}
	res, err := h.Invoke(ctx, "thread.send", map[string]string{"text": req.Arg("text")}, pluginsdk.UiContext{ThreadID: id})
	if err != nil {
		return pluginsdk.CommandResult{}, fmt.Errorf("thread.send: %w", err)
	}
	h.Log().Info("sent a message", "thread", id)
	return pluginsdk.CommandResult{Message: "sent: " + res.Message}, nil
}

func remember(ctx context.Context, h *pluginsdk.Host, req pluginsdk.CommandRequest) (pluginsdk.CommandResult, error) {
	if err := h.Secrets().Set(ctx, wordKey, req.Arg("word")); err != nil {
		return pluginsdk.CommandResult{}, err
	}
	h.Log().Info("remembered a word") // never the value
	return pluginsdk.CommandResult{Message: "remembered (in the Keychain)"}, nil
}

func recall(ctx context.Context, h *pluginsdk.Host, _ pluginsdk.CommandRequest) (pluginsdk.CommandResult, error) {
	word, ok, err := h.Secrets().Get(ctx, wordKey)
	switch {
	case err != nil:
		return pluginsdk.CommandResult{}, err
	case !ok:
		return pluginsdk.CommandResult{Message: "nothing remembered yet (code-foundry plugin hello remember <word>)"}, nil
	}
	return pluginsdk.CommandResult{Message: "the word is " + word}, nil
}

// unpin withdraws the pinned surface from a thread (the hello.pinned context fact).
func unpin(_ context.Context, h *pluginsdk.Host, req pluginsdk.CommandRequest) (pluginsdk.CommandResult, error) {
	id, err := threadArg(req)
	if err != nil {
		return pluginsdk.CommandResult{}, err
	}
	if err := h.ClearContext("pinned", pluginsdk.ForThread(id)); err != nil {
		return pluginsdk.CommandResult{}, err
	}
	return pluginsdk.CommandResult{Message: "unpinned from " + id}, nil
}

func forget(ctx context.Context, h *pluginsdk.Host, _ pluginsdk.CommandRequest) (pluginsdk.CommandResult, error) {
	if err := h.Secrets().Delete(ctx, wordKey); err != nil {
		return pluginsdk.CommandResult{}, err
	}
	return pluginsdk.CommandResult{Message: "forgotten"}, nil
}

// markKey is the key of hello's notification about a thread: one per thread, so marking
// it again updates the card and level none withdraws it.
func markKey(thread string) string { return "mark:" + thread }

// mark posts, or with level none withdraws, hello's notification about a thread. Its button
// runs hello's own open command.
func mark(ctx context.Context, h *pluginsdk.Host, req pluginsdk.CommandRequest) (pluginsdk.CommandResult, error) {
	id, err := threadArg(req)
	if err != nil {
		return pluginsdk.CommandResult{}, err
	}
	level := req.Arg("level")
	if level == "none" {
		gone, err := h.WithdrawNotification(ctx, markKey(id))
		if err != nil {
			return pluginsdk.CommandResult{}, fmt.Errorf("mark: %w", err)
		}
		if !gone {
			return pluginsdk.CommandResult{Message: "no mark on " + id}, nil
		}
		return pluginsdk.CommandResult{Message: "withdrew the mark on " + id}, nil
	}
	res, err := h.Notify(ctx, pluginsdk.Notification{
		Key: markKey(id), Level: level, Title: req.Arg("reason"), ThreadID: id,
		Actions: []pluginsdk.NotificationAction{pluginsdk.CommandAction("Open Hello", "open", map[string]string{"thread": id})},
	})
	if err != nil {
		return pluginsdk.CommandResult{}, fmt.Errorf("mark: %w", err)
	}
	return pluginsdk.CommandResult{Message: fmt.Sprintf("%s mark on %s: %s (%s, %s)", level, id, req.Arg("reason"), res.Outcome, res.Status)}, nil
}

// openDemo shows the demo beside a thread, taking the user there.
func openDemo(ctx context.Context, h *pluginsdk.Host, req pluginsdk.CommandRequest) (pluginsdk.CommandResult, error) {
	id, err := threadArg(req)
	if err != nil {
		return pluginsdk.CommandResult{}, err
	}
	return h.Invoke(ctx, "plugin.hello.show.demo", map[string]string{"focus": "true"}, pluginsdk.UiContext{ThreadID: id})
}

// eventKind names an event by its source and change ("threadList.updated"), from the
// protojson's first keys.
func eventKind(raw json.RawMessage) string {
	var ev map[string]json.RawMessage
	if json.Unmarshal(raw, &ev) != nil {
		return "?"
	}
	for k, v := range ev {
		if k == "seq" || k == "epoch" {
			continue
		}
		var inner map[string]json.RawMessage
		if json.Unmarshal(v, &inner) == nil {
			for ik := range inner {
				return k + "." + ik
			}
		}
		return k
	}
	return "?"
}
