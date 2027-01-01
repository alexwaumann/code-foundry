// Command hello is the example Code Foundry plugin with a Go backend (plugin.json beside
// it). It shows what a backend is for, with one small page on top (page.go, ui/): commands
// with args and context, a host command run on the user's behalf, the Keychain, logging, a
// context fact that makes a surface available, a watch of the app's data, notifications, the
// session environment, a Claude thread and a terminal of its own that open in tabs
// (owned.go), and a wake source agents subscribe to (wakes.go). A plugin that only reads and
// shows data needs no backend: see checklist, pulse and reader.
//
// Build it with `make plugins`, then link it for development:
//
//	code-foundry plugin install ./plugins/examples/hello --enable
//	code-foundry plugin hello greet Ada
//	code-foundry plugin hello send "hi" --context-thread <thread id>
//	code-foundry plugin hello remember swordfish && code-foundry plugin hello recall
//	code-foundry plugin hello mark --context-thread <thread id> --level warning --reason "look here"
//	code-foundry plugin check hello demo --context-thread <thread id>
//	code-foundry plugin act hello demo click --context-thread <thread id>
//	code-foundry plugin hello read-shell
//	code-foundry thread subscribe --plugin hello/tick --arg every=2s --thread <thread id>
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
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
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
	var threads atomic.Int64
	own := &owned{}
	ticks := newTicker()
	return pluginsdk.Plugin{
		OnWakeSubscribed:   func(_ context.Context, h *pluginsdk.Host, s pluginsdk.WakeSubscription) { ticks.subscribed(h, s) },
		OnWakeUnsubscribed: func(_ context.Context, h *pluginsdk.Host, u pluginsdk.WakeUnsubscribed) { ticks.unsubscribed(h, u) },
		// After a start's replay: hello keeps its ticks in memory, so there is nothing saved
		// to prune; a plugin that saves subscriptions drops those not replayed here.
		OnWakeArmed: func(_ context.Context, h *pluginsdk.Host, a pluginsdk.WakeArmed) {
			h.Log().Info("wake subscriptions replayed", "count", a.Count)
		},
		Init: func(ctx context.Context, h *pluginsdk.Host) error {
			h.Log().Info("hello is up", "host", h.HostVersion(), "data_dir", h.DataDir(), "dev", h.Dev())
			// Every new Claude thread gets CF_HELLO=1 while hello is enabled.
			res, err := h.SetEnvironment(ctx, pluginsdk.Environment{Env: map[string]string{"CF_HELLO": "1"}})
			if err != nil {
				return fmt.Errorf("session environment: %w", err)
			}
			for _, is := range res.Issues {
				h.Log().Warn("session environment issue", "issue", is)
			}
			// How many threads the user has: the total of thread.list, which is all that this
			// watch hears of. It lasts as long as the process does.
			updates, err := pluginsdk.Watch(context.Background(), h, pageapi.ThreadList, pageapi.ThreadFilter{}, "total")
			if err != nil {
				return fmt.Errorf("watch the threads: %w", err)
			}
			go func() {
				for u := range updates {
					if u.Err != nil {
						h.Log().Warn("thread list", "err", u.Err)
						continue
					}
					threads.Store(int64(u.Value.Total))
					h.Log().Info("threads", "total", u.Value.Total)
				}
			}()
			return nil
		},
		Commands: map[string]pluginsdk.CommandFunc{
			"greet":      greet,
			"greet-pr":   greetPR,
			"greet-pick": greetPick,
			"ask":        ask,
			"send":       send,
			"remember":   remember,
			"recall":     recall,
			"forget":     forget,
			"unpin":      unpin,
			"mark":       mark,
			"open":       openDemo,
			"read-shell": own.readShell,
			"fire-tick":  ticks.fireTick,
			"threads": func(context.Context, *pluginsdk.Host, pluginsdk.CommandRequest) (pluginsdk.CommandResult, error) {
				n := threads.Load()
				js, _ := json.Marshal(map[string]int64{"threads": n})
				return pluginsdk.CommandResult{Message: strconv.FormatInt(n, 10) + " threads", JSON: js}, nil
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

// people are who greetPick offers, in their groups; one is away and cannot be picked now.
var people = []pageapi.PickerItem{
	{ID: "ada", Name: "Ada", Icon: "user", Detail: "Engines", Group: "Team"},
	{ID: "sam", Name: "Sam", Icon: "user", Detail: "Compilers", Group: "Team"},
	{ID: "kim", Name: "Kim", Icon: "user", Group: "Team", Disabled: "Away today"},
	{ID: "world", Name: "The world", Icon: "globe", Group: "Everyone"},
}

// greetPick has the user pick who to greet in the app's palette (picker.show). A pick answers
// the user, so it is shown from a command the user runs, with that command's context, and it
// closes when the command ends: its timeoutSeconds is the time the user has to pick.
func greetPick(ctx context.Context, h *pluginsdk.Host, req pluginsdk.CommandRequest) (pluginsdk.CommandResult, error) {
	items, err := json.Marshal(people)
	if err != nil {
		return pluginsdk.CommandResult{}, err
	}
	res, err := h.Invoke(ctx, pluginsdk.InvokeParams{
		Command: "picker.show", Args: map[string]string{"title": "Say hello to", "placeholder": "Name…", "items": string(items)}, Context: req.Context,
	})
	if err != nil {
		return pluginsdk.CommandResult{}, fmt.Errorf("picker.show: %w", err)
	}
	var picked pageapi.PickerShowResult
	if err := json.Unmarshal(res.JSON, &picked); err != nil {
		return pluginsdk.CommandResult{}, fmt.Errorf("picker.show's answer: %w", err)
	}
	for _, p := range people {
		if p.ID == picked.Item {
			return greet(ctx, h, pluginsdk.CommandRequest{Args: map[string]string{"name": p.Name}})
		}
	}
	return pluginsdk.CommandResult{Message: "nobody greeted"}, nil
}

// greetings are the buttons ask offers, left to right: the last is the main one.
var greetings = []pageapi.DialogButton{{ID: "wave", Label: "Wave"}, {ID: "nod", Label: "Nod"}, {ID: "hug", Label: "Hug"}}

// ask asks the user how to greet them in the app's dialog (dialog.show) and says which button
// they pressed. As with greetPick, the user runs it, and its timeoutSeconds is their time to
// answer; Cancel, or closing the dialog, is an answer too: cancelled, with how they closed it.
func ask(ctx context.Context, h *pluginsdk.Host, req pluginsdk.CommandRequest) (pluginsdk.CommandResult, error) {
	buttons, err := json.Marshal(greetings)
	if err != nil {
		return pluginsdk.CommandResult{}, err
	}
	res, err := h.Invoke(ctx, pluginsdk.InvokeParams{
		Command: "dialog.show",
		Args: map[string]string{
			"title": "How should Hello greet you?", "subtitle": "A greeting from the Hello plugin",
			"text": "Pick one, and the command says which you pressed.", "buttons": string(buttons),
		},
		Context: req.Context,
	})
	if err != nil {
		return pluginsdk.CommandResult{}, fmt.Errorf("dialog.show: %w", err)
	}
	var answer pageapi.QuestionResult
	if err := json.Unmarshal(res.JSON, &answer); err != nil {
		return pluginsdk.CommandResult{}, fmt.Errorf("dialog.show's answer: %w", err)
	}
	if answer.Status == pageapi.DialogCancelled || answer.Data == nil {
		js, _ := json.Marshal(map[string]string{"closed": string(answer.Reason)})
		return pluginsdk.CommandResult{Message: "You closed the question (" + string(answer.Reason) + ")", JSON: js}, nil
	}
	for _, b := range greetings {
		if b.ID == answer.Data.Button {
			js, _ := json.Marshal(map[string]string{"pressed": b.ID})
			return pluginsdk.CommandResult{Message: "You pressed " + b.Label, JSON: js}, nil
		}
	}
	return pluginsdk.CommandResult{}, fmt.Errorf("dialog.show answered with a button it was not given: %q", answer.Data.Button)
}

// greetPR greets the pull request its menu ran it for: the host fills the pr arg
// ("owner/name#123") with the one clicked, the pull request tab, else the thread's.
func greetPR(_ context.Context, _ *pluginsdk.Host, req pluginsdk.CommandRequest) (pluginsdk.CommandResult, error) {
	pr := req.Arg("pr")
	js, _ := json.Marshal(map[string]string{"greeting": "Hello, " + pr + "!", "pr": pr})
	return pluginsdk.CommandResult{Message: "Hello, " + pr + "!", JSON: js}, nil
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
	res, err := h.Invoke(ctx, pluginsdk.InvokeParams{
		Command: "thread.send", Args: map[string]string{"text": req.Arg("text")}, Context: pluginsdk.UiContext{ThreadID: id},
	})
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
func unpin(ctx context.Context, h *pluginsdk.Host, req pluginsdk.CommandRequest) (pluginsdk.CommandResult, error) {
	id, err := threadArg(req)
	if err != nil {
		return pluginsdk.CommandResult{}, err
	}
	if err := h.SetContext(ctx, pluginsdk.ContextParams{Key: "pinned", Value: nil, Thread: id}); err != nil {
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
		res, err := h.WithdrawNotification(ctx, pluginsdk.NotificationWithdraw{Key: markKey(id)})
		if err != nil {
			return pluginsdk.CommandResult{}, fmt.Errorf("mark: %w", err)
		}
		if !res.Withdrawn {
			return pluginsdk.CommandResult{Message: "no mark on " + id}, nil
		}
		return pluginsdk.CommandResult{Message: "withdrew the mark on " + id}, nil
	}
	res, err := h.Notify(ctx, pluginsdk.Notification{
		Key: markKey(id), Level: pageapi.NotificationLevel(level), Title: req.Arg("reason"), Thread: id,
		Actions: []pluginsdk.NotificationAction{pluginsdk.CommandAction("Open Hello", "open", map[string]string{"thread": id})},
	})
	if err != nil {
		return pluginsdk.CommandResult{}, fmt.Errorf("mark: %w", err)
	}
	return pluginsdk.CommandResult{Message: fmt.Sprintf("%s mark on %s: %s (%s, %s)", level, id, req.Arg("reason"), res.Outcome, res.State)}, nil
}

// openDemo shows the demo beside a thread, taking the user there.
func openDemo(ctx context.Context, h *pluginsdk.Host, req pluginsdk.CommandRequest) (pluginsdk.CommandResult, error) {
	id, err := threadArg(req)
	if err != nil {
		return pluginsdk.CommandResult{}, err
	}
	res, err := h.Invoke(ctx, pluginsdk.InvokeParams{
		Command: "plugin.hello.show.demo", Args: map[string]string{"focus": "true"}, Context: pluginsdk.UiContext{ThreadID: id},
	})
	return res.CommandResult, err
}
