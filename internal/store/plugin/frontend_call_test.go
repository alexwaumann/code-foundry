package plugin_test

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func TestFrontendCalls(t *testing.T) { onBothPages(t, testFrontendCalls) }

func testFrontendCalls(t *testing.T, backend bool) {
	emit := &commandtest.Emitter{Delivered: 1, OpenWindows: 1}
	e := newEnv(t, func(o *plugin.Options) {
		o.Facts = &fakeFacts{threads: map[string]plugin.ThreadFacts{"s-1": {ID: "s-1"}}}
		o.Emitter = emit
		o.Providers = appActions(t)
	})
	id := command.ArgSpec{Name: "thread", Type: command.String, Context: command.ContextThread, Required: true}
	pins := 0
	if err := e.reg.RegisterAll(
		command.Command{Name: "thread.list", Title: "Threads", Category: "Thread", ReadOnly: true,
			Run: func(context.Context, command.Context, command.Args) (command.Result, error) {
				t.Error("a command answered a read")
				return command.Result{}, nil
			}},
		command.Command{Name: "thread.pin", Title: "Pin", Category: "Thread",
			Args: []command.ArgSpec{id, {Name: "pinned", Type: command.Bool}}, Run: func(_ context.Context, c command.Context, a command.Args) (command.Result, error) {
				if c.Origin != command.OriginPlugin || a.String("thread") != "s-1" || c.ActiveThreadID != "s-1" || a.Bool("pinned") || !a.Has("pinned") {
					t.Errorf("target %+v args %+v", c, a)
				}
				pins++
				return command.Result{Message: "unpinned", JSON: map[string]string{"name": "private"}}, nil
			}},
		command.Command{Name: "thread.rename", Title: "Rename", Category: "Thread",
			Args: []command.ArgSpec{id, {Name: "name", Type: command.String, Required: true}}, Confirm: "Rename to {name}?",
			Run: func(_ context.Context, _ command.Context, _ command.Args) (command.Result, error) {
				t.Fatal("confirmed for the user")
				return command.Result{}, nil
			}},
	); err != nil {
		t.Fatal(err)
	}
	e.backend = backend
	board, detail, w, call := e.frontendCalls()
	denied := plugin.ErrFailedPrecondition
	call(board, true, "thread.list", "{}", denied)
	call(board, false, "thread.pin", `{"pinned":false}`, denied)
	call(detail, true, "thread.pin", `{"pinned":false}`, denied)
	call(detail, false, "plugin.enable", "{}", denied)
	call(detail, false, "thread.list", "{}", denied)
	// One refused for itself is no ErrNotRun, which says that its page changed under it.
	if _, err := e.m.CallFrontend(t.Context(), plugin.FrontendCall{Instance: detail.Instance, Binding: detail.Binding, Version: detail.Version, Command: "plugin.enable", ArgsJSON: "{}"}); !errors.Is(err, denied) || errors.Is(err, plugin.ErrNotRun) {
		t.Fatalf("plugin.enable: %v, want a refusal of its own", err)
	}
	for _, raw := range []string{`{"thread":"s-2","pinned":true}`, `{"pinned":1}`, "null", "[]", "{", strings.Repeat(" ", 8192) + `{"pinned":true}`} {
		call(detail, false, "thread.pin", raw, plugin.ErrInvalidArgument)
	}
	// What is refused as its page is not the one mounted ran not at all, and may go again.
	stale := detail
	stale.Version++
	call(stale, false, "thread.pin", `{"pinned":false}`, plugin.ErrNotRun)
	stale = detail
	stale.Binding = board.Binding
	call(stale, false, "thread.pin", `{"pinned":false}`, plugin.ErrNotRun)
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
	call(detail, false, "thread.pin", `{"pinned":false}`, plugin.ErrNotRun)
}

// listedTerminal reads terminal.list as the one terminal that it names.
type listedTerminal struct{}

func (listedTerminal) Normalize(*pageapi.TerminalListArgs) error { return nil }

func (listedTerminal) Read(_ context.Context, a pageapi.TerminalListArgs) (pageapi.TerminalListResult, error) {
	return pageapi.TerminalListResult{Items: []pageapi.Terminal{{ID: a.Terminal, State: "running", Kind: "shell", Labels: []pageapi.TerminalLabel{}}}}, nil
}

func (listedTerminal) Changes(pageapi.TerminalListArgs) []plugin.Change { return nil }

type companionSink chan plugin.CompanionRequest

func (r companionSink) Companion(_ context.Context, p plugin.CompanionRequest) (string, error) {
	r <- p
	return "t-1", nil
}

// A page's own shell, by a key of its own: terminal.new {key} opens it, terminal.list {key}
// reads it, and nothing else may be given with the key.
func TestFrontendCompanions(t *testing.T) { onBothPages(t, testFrontendCompanions) }

func testFrontendCompanions(t *testing.T, backend bool) {
	record := make(companionSink, 24)
	e := newEnv(t, func(o *plugin.Options) {
		o.Companions = record
		o.Facts = &fakeFacts{threads: map[string]plugin.ThreadFacts{"s-1": {ID: "s-1"}}}
		o.Providers = append(o.Providers, plugin.Watched(pageapi.TerminalList, listedTerminal{}))
	})
	e.backend = backend
	board, detail, w, call := e.frontendCalls()
	const key = `{"key":"review.42"}`
	denied := plugin.ErrFailedPrecondition
	call(board, true, "terminal.new", key, denied)
	call(board, false, "terminal.list", key, denied)
	stale := detail
	stale.Binding = board.Binding
	call(stale, false, "terminal.new", key, plugin.ErrNotRun)
	for _, raw := range []string{`{"key":"./x"}`, `{"key":"review","terminal":"t-1"}`, `{"key":"review","cwd":"/tmp"}`, `{"key":"review","argv":["x"]}`, `{"key":"` + strings.Repeat("a", 65) + `"}`} {
		call(board, false, "terminal.new", raw, plugin.ErrInvalidArgument)
	}
	if len(record) != 0 {
		t.Fatal("refused request reached terminal host")
	}
	if r := call(board, false, "terminal.new", key, nil); !strings.Contains(string(r.JSON), `"id":"t-1"`) {
		t.Fatalf("terminal.new gave %s, want the terminal", r.JSON)
	}
	if r := call(board, true, "terminal.list", key, nil); !strings.Contains(string(r.JSON), `"items":[{"id":"t-1"`) {
		t.Fatalf("terminal.list gave %s, want the terminal", r.JSON)
	}
	call(detail, false, "terminal.new", key, nil)
	call(detail, false, "terminal.new", `{"key":"review.43"}`, nil)
	if len(record) != 4 {
		t.Fatalf("want four calls, got %d", len(record))
	}
	got := []plugin.CompanionRequest{<-record, <-record, <-record, <-record}
	if got[0].ThreadID != "" || got[0].Instance != board.Instance || got[2].ThreadID != "s-1" || got[2].Instance != detail.Instance ||
		got[0].Link == "" || got[0].Link != got[1].Link || got[2].Link == got[0].Link || got[2].Link == got[3].Link ||
		!got[0].Open || got[1].Open {
		t.Fatalf("links must be stable per key and surface, open only by terminal.new: %+v", got)
	}
	w.cancel()
	for range w.ch {
	}
	call(detail, false, "terminal.new", key, plugin.ErrNotRun)
}

type frontendCaller func(plugin.FrontendCall, bool, string, string, error) plugin.FrontendResult

// openPage mounts a surface of the demo plugin as thread's tab would, and checks what its
// page may call.
func (e *env) openPage(surface, thread string) (plugin.FrontendCall, *watcher) {
	t := e.t
	t.Helper()
	ctx, cancel := context.WithCancel(t.Context())
	t.Cleanup(cancel)
	key, ch, err := e.m.WatchSurface(ctx, plugin.SurfaceRef{Plugin: "demo", Surface: surface, Context: command.Context{ActiveThreadID: thread}})
	if err != nil {
		t.Fatal(err)
	}
	w := &watcher{t: t, key: key, ch: ch, cancel: cancel}
	v := w.view("bound page", func(v *plugin.SurfaceView) bool {
		return v.Frontend != nil && !e.backend || v.PageAssets != nil && e.backend
	})
	ops := e.opts.Operations
	if ops == nil {
		ops = pageapi.Operations()
	}
	var reads, writes []string
	for _, op := range ops {
		// Neither is a view of a File tab.
		if op.Needs == pageapi.LinkedThread && surface == "overview" || op.Needs == pageapi.OwnFile {
			continue
		}
		if op.Kind == pageapi.Read {
			reads = append(reads, op.Name)
		} else {
			writes = append(writes, op.Name)
		}
	}
	if !slices.Equal(v.Reads, reads) || !slices.Equal(v.Commands, writes) {
		t.Fatalf("wrong reads or commands: %q, %q", v.Reads, v.Commands)
	}
	return plugin.FrontendCall{Instance: key, Binding: v.PreferencesID, Version: v.Version}, w
}

// Load both scopes with the same active thread and bind each document separately. With e.backend
// the plugin has a Go backend that sends the pages.
func (e *env) frontendCalls() (plugin.FrontendCall, plugin.FrontendCall, *watcher, frontendCaller) {
	t := e.t
	t.Helper()
	ctx := t.Context()
	dir := filepath.Join(e.opts.Dir, "demo")
	for _, name := range []string{"ui", "bin"} {
		if err := os.MkdirAll(filepath.Join(dir, name), 0700); err != nil {
			t.Fatal(err)
		}
	}
	exec := ""
	if e.backend {
		exec = `"exec":["bin/plugin"],`
		script := fmt.Sprintf("#!/bin/sh\n%s=1 exec '%s'\n", surfaceHelperEnv, plugin.HelperBin(t))
		if err := os.WriteFile(filepath.Join(dir, "bin", "plugin"), []byte(script), 0700); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(dir, "ui", "index.html"), []byte("ok"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "plugin.json"), []byte(`{"name":"demo","protocol":2,"version":"1.0.0",`+exec+`"surfaces":[
	{"id":"overview","title":"Activity","scope":"global","entry":"ui/index.html"},
	{"id":"detail","title":"Details","scope":"thread","entry":"ui/index.html"}]}`), 0600); err != nil {
		t.Fatal(err)
	}
	m := e.start()
	if consent, err := m.Enable(ctx, "demo", false); err != nil || !consent.NeedsConsent {
		t.Fatal(consent, err)
	}
	if _, err := m.Enable(ctx, "demo", true); err != nil {
		t.Fatal(err)
	}
	e.waitState("demo", plugin.StateRunning)
	board, _ := e.openPage("overview", "s-1")
	detail, w := e.openPage("detail", "s-1")
	call := func(req plugin.FrontendCall, read bool, name, raw string, want error) plugin.FrontendResult {
		t.Helper()
		req.ReadOnly, req.Command, req.ArgsJSON = read, name, raw
		result, err := m.CallFrontend(ctx, req)
		if !errors.Is(err, want) {
			t.Fatalf("%s %q: %v, want %v", name, raw, err, want)
		}
		if want == plugin.ErrNotRun && !errors.Is(err, plugin.ErrFailedPrecondition) {
			t.Fatalf("%s %q: %v is no failed precondition", name, raw, err)
		}
		// Only what was refused before any of it ran says so: the window sends that again.
		if want != plugin.ErrNotRun && errors.Is(err, plugin.ErrNotRun) {
			t.Fatalf("%s %q: %v says that nothing of it ran", name, raw, err)
		}
		return result
	}
	return board, detail, w, call
}
