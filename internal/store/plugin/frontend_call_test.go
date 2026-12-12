package plugin_test

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk"
)

func TestFrontendCalls(t *testing.T) {
	emit := &commandtest.Emitter{Delivered: 1, OpenWindows: 1}
	e := newEnv(t, func(o *plugin.Options) {
		o.Facts = &fakeFacts{threads: map[string]plugin.ThreadFacts{"s-1": {ID: "s-1"}}}
		o.Emitter = emit
	})
	id := command.ArgSpec{Name: "id", Type: command.String, Context: command.ContextThread, Required: true}
	pins := 0
	if err := e.reg.RegisterAll(
		command.Command{Name: "thread.list", Title: "Threads", Category: "Thread", ReadOnly: true,
			Args: []command.ArgSpec{{Name: "archived", Type: command.Bool}, {Name: "limit", Type: command.Int}, {Name: "status", Type: command.Enum, Enum: []string{"idle", "busy"}}},
			Run: func(_ context.Context, c command.Context, a command.Args) (command.Result, error) {
				if c.Origin != command.OriginPlugin || c.ActiveThreadID != "" || !a.Bool("archived") || a.Int("limit") != 3 || a.String("status") != "idle" {
					t.Errorf("read context %+v args %+v", c, a)
				}
				return command.Result{Message: "found", JSON: map[string]int{"count": 2}}, nil
			}},
		command.Command{Name: "thread.pin", Title: "Pin", Category: "Thread", Page: command.PageState,
			Args: []command.ArgSpec{id, {Name: "pinned", Type: command.Bool}}, Run: func(_ context.Context, c command.Context, a command.Args) (command.Result, error) {
				if c.Origin != command.OriginPlugin || a.String("id") != "s-1" || c.ActiveThreadID != "s-1" || a.Bool("pinned") || !a.Has("pinned") {
					t.Errorf("target %+v args %+v", c, a)
				}
				pins++
				return command.Result{Message: "unpinned", JSON: map[string]string{"name": "private"}}, nil
			}},
		command.Command{Name: "thread.rename", Title: "Rename", Category: "Thread", Page: command.PageState,
			Args: []command.ArgSpec{id, {Name: "name", Type: command.String, Required: true}}, Confirm: "Rename to {name}?",
			Run: func(_ context.Context, _ command.Context, _ command.Args) (command.Result, error) {
				t.Fatal("confirmed for the user")
				return command.Result{}, nil
			}},
	); err != nil {
		t.Fatal(err)
	}
	board, detail, w, call := e.frontendCalls("thread.list", "thread.pin", "thread.rename")
	if r := call(board, true, "thread.list", `{"archived":true,"limit":3,"status":"idle"}`, nil); r.Message != "found" || string(r.JSON) != `{"count":2}` || r.Asked {
		t.Fatal(r)
	}
	denied := plugin.ErrFailedPrecondition
	call(board, false, "thread.pin", `{"pinned":false}`, denied)
	call(detail, true, "thread.pin", `{"pinned":false}`, denied)
	call(detail, true, "thread.get", "{}", denied)
	call(detail, false, "plugin.enable", "{}", denied)
	call(detail, false, "thread.list", "{}", denied)
	for _, raw := range []string{`{"limit":1.5}`, `{"limit":-1}`, `{"archived":"true"}`, `{"status":"wrong"}`, `{"all":true}`, "null", "[]", "{", strings.Repeat(" ", 8192) + "{}"} {
		call(board, true, "thread.list", raw, plugin.ErrInvalidArgument)
	}
	for _, raw := range []string{`{"id":"s-2","pinned":true}`, `{"pinned":1}`, `{"pinned":null}`, "{}"} {
		call(detail, false, "thread.pin", raw, plugin.ErrInvalidArgument)
	}
	stale := detail
	stale.Version++
	call(stale, false, "thread.pin", `{"pinned":false}`, denied)
	stale = detail
	stale.Binding = board.Binding
	call(stale, false, "thread.pin", `{"pinned":false}`, denied)
	if r := call(detail, false, "thread.pin", `{"pinned":false}`, nil); r.Message != "unpinned" || len(r.JSON) != 0 || pins != 1 {
		t.Fatal(r, pins)
	}
	if r := call(detail, false, "thread.rename", `{"name":"next"}`, nil); !r.Asked {
		t.Fatal("missing confirmation", r)
	}
	intents := emit.Intents()
	if len(intents) == 0 {
		t.Fatal("missing confirmation intent")
	}
	ask := intents[len(intents)-1].GetInvokeCommand()
	if ask.GetCaller() != "plugin:demo" || ask.GetContext().GetActiveThreadId() != "s-1" || ask.GetArgs()["name"] != "next" {
		t.Fatal(ask)
	}
	w.cancel()
	for range w.ch {
	}
	call(detail, false, "thread.pin", `{"pinned":false}`, denied)
}

type companionSink chan plugin.CompanionRequest

func (r companionSink) Companion(_ context.Context, p plugin.CompanionRequest) (pluginsdk.CompanionState, error) {
	r <- p
	return pluginsdk.CompanionState{State: "open", Retained: true}, nil
}

func TestFrontendCompanions(t *testing.T) {
	record := make(companionSink, 24)
	e := newEnv(t, func(o *plugin.Options) {
		o.Companions = record
		o.Facts = &fakeFacts{threads: map[string]plugin.ThreadFacts{"s-1": {ID: "s-1"}}}
	})
	board, detail, w, call := e.frontendCalls("companion.open", "companion.status")
	const task = `{"task":"review.42"}`
	denied := plugin.ErrFailedPrecondition
	call(board, true, "companion.open", task, denied)
	call(board, false, "companion.status", task, denied)
	call(detail, false, "companion.focus", task, denied)
	call(detail, false, "companion.detach", task, denied)
	stale := detail
	stale.Binding = board.Binding
	call(stale, false, "companion.open", task, denied)
	for _, raw := range []string{`{}`, `{"task":42}`, `{"task":"./x"}`, `{"task":"review","id":"t-1"}`, `{"task":"review","cwd":"/tmp"}`, `{"task":"review","argv":["x"]}`, `{"task":"` + strings.Repeat("a", 65) + `"}`} {
		call(board, false, "companion.open", raw, plugin.ErrInvalidArgument)
	}
	if len(record) != 0 {
		t.Fatal("refused request reached terminal host")
	}
	if r := call(board, false, "companion.open", task, nil); len(r.JSON) != 0 {
		t.Fatal("open returned terminal data")
	}
	if r := call(board, true, "companion.status", task, nil); string(r.JSON) != `{"state":"open","retained":true}` {
		t.Fatal(string(r.JSON))
	}
	call(detail, false, "companion.open", task, nil)
	call(detail, false, "companion.open", `{"task":"review.43"}`, nil)
	if len(record) != 4 {
		t.Fatalf("want four calls, got %d", len(record))
	}
	got := []plugin.CompanionRequest{<-record, <-record, <-record, <-record}
	if got[0].ThreadID != "" || got[0].Instance != board.Instance || got[2].ThreadID != "s-1" || got[2].Instance != detail.Instance ||
		got[0].Link == "" || got[0].Link != got[1].Link || got[2].Link == got[0].Link || got[2].Link == got[3].Link {
		t.Fatalf("links must be stable per task and surface: %+v", got)
	}
	w.cancel()
	for range w.ch {
	}
	call(detail, false, "companion.open", task, denied)
}

type frontendCaller func(plugin.FrontendCall, bool, string, string, error) plugin.FrontendResult

// Load both scopes with the same active thread and bind each document separately.
func (e *env) frontendCalls(commands ...string) (plugin.FrontendCall, plugin.FrontendCall, *watcher, frontendCaller) {
	t := e.t
	t.Helper()
	ctx := t.Context()
	grants, _ := json.Marshal(commands)
	dir := filepath.Join(e.opts.Dir, "demo")
	if err := os.MkdirAll(filepath.Join(dir, "ui"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "ui", "index.html"), []byte("ok"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "plugin.json"), []byte(`{"name":"demo","protocol":1,"version":"1.0.0","permissions":{"commands":`+string(grants)+`},"surfaces":[
	{"id":"overview","title":"Activity","scope":"global","entry":"ui/index.html"},
	{"id":"detail","title":"Details","scope":"thread","entry":"ui/index.html"}]}`), 0600); err != nil {
		t.Fatal(err)
	}
	m := e.start()
	if consent, err := m.Enable(ctx, "demo", false); err != nil || !consent.NeedsConsent || !strings.Contains(consent.Consent, commands[0]) {
		t.Fatal(consent, err)
	}
	if _, err := m.Enable(ctx, "demo", true); err != nil {
		t.Fatal(err)
	}
	e.waitState("demo", plugin.StateRunning)
	open := func(surface string) (plugin.FrontendCall, *watcher) {
		t.Helper()
		wctx, cancel := context.WithCancel(ctx)
		t.Cleanup(cancel)
		key, ch, err := m.WatchSurface(wctx, plugin.SurfaceRef{Plugin: "demo", Surface: surface, Context: command.Context{ActiveThreadID: "s-1"}})
		if err != nil {
			t.Fatal(err)
		}
		w := &watcher{t: t, key: key, ch: ch, cancel: cancel}
		v := w.view("bound page", func(v *plugin.SurfaceView) bool { return v.Frontend != nil })
		var reads, writes []string
		for _, name := range commands {
			spec, _ := pluginsdk.PageCommand(name)
			if spec.Thread && surface == "overview" {
				continue
			}
			if spec.ReadOnly {
				reads = append(reads, name)
			} else {
				writes = append(writes, name)
			}
		}
		if !slices.Equal(v.Frontend.Reads, reads) || !slices.Equal(v.Frontend.Commands, writes) {
			t.Fatalf("wrong reads or commands: %+v", v.Frontend)
		}
		return plugin.FrontendCall{Instance: key, Binding: v.PreferencesID, Version: v.Version}, w
	}
	board, _ := open("overview")
	detail, w := open("detail")
	call := func(req plugin.FrontendCall, read bool, name, raw string, want error) plugin.FrontendResult {
		t.Helper()
		req.ReadOnly, req.Command, req.ArgsJSON = read, name, raw
		result, err := m.CallFrontend(ctx, req)
		if !errors.Is(err, want) {
			t.Fatalf("%s %q: %v, want %v", name, raw, err, want)
		}
		return result
	}
	return board, detail, w, call
}
