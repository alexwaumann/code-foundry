package plugin_test

import (
	"context"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
)

func TestFrontendLifecycle(t *testing.T) {
	feed := &countFeed{}
	e := newEnv(t, func(o *plugin.Options) {
		o.Events = feed
		o.Facts = &fakeFacts{threads: map[string]plugin.ThreadFacts{"s-1": {ID: "s-1"}}}
	})
	var owner string
	if err := e.reg.Register(command.Command{Name: "terminal.new", Title: "Terminal", Category: "Terminal", Run: func(_ context.Context, c command.Context, _ command.Args) (command.Result, error) {
		if c.Origin != command.OriginPlugin {
			t.Errorf("origin %v", c.Origin)
		}
		owner = c.ActiveThreadID
		return command.Result{}, nil
	}}); err != nil {
		t.Fatal(err)
	}
	dir := filepath.Join(e.opts.Dir, "demo")
	if err := os.MkdirAll(filepath.Join(dir, "ui"), 0755); err != nil {
		t.Fatal(err)
	}
	write := func(name, body string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(dir, name), []byte(body), 0644); err != nil {
			t.Fatal(err)
		}
	}
	write("ui/index.html", "first")
	write("plugin.json", `{"name":"demo","protocol":1,"version":"1.0.0","permissions":{"events":["threads"],"commands":["terminal.new"]},"surfaces":[{"id":"board","title":"Board","entry":"ui/index.html"}]}`)
	ctx := t.Context()
	m := e.start()
	res, err := m.Enable(ctx, "demo", false)
	if err != nil || !res.NeedsConsent || !strings.Contains(res.Consent, "sandbox") || !strings.Contains(res.Consent, "threads") {
		t.Fatalf("consent: %+v %v", res, err)
	}
	if _, err := m.Enable(ctx, "demo", true); err != nil {
		t.Fatal(err)
	}
	if p := e.waitState("demo", plugin.StateRunning); p.PID != 0 {
		t.Fatalf("started process %d", p.PID)
	}
	wctx, cancel := context.WithCancel(ctx)
	defer cancel()
	key, ch, err := m.WatchSurface(wctx, plugin.SurfaceRef{Plugin: "demo", Surface: "board", Context: command.Context{ActiveThreadID: "s-1"}})
	if err != nil {
		t.Fatal(err)
	}
	w := watcher{t: t, key: key, ch: ch, cancel: cancel}
	first := w.view("first", func(v *plugin.SurfaceView) bool { return v.Frontend != nil })
	pg := first.Frontend
	if pg.BackgroundOwner != "" || string(pg.Files[pg.Entry].Data) != "first" || !slices.Equal(pg.Actions, []string{"open-terminal"}) || !strings.Contains(string(pg.Context), "s-1") {
		t.Fatalf("page: %+v", pg)
	}
	_, err = m.Act(ctx, plugin.ActRequest{Instance: key, Version: first.Version, Key: "open-terminal", Context: command.Context{ActiveThreadID: "s-2"}})
	if err != nil || owner != "s-1" {
		t.Fatalf("linked terminal for %q: %v", owner, err)
	}
	for _, req := range []plugin.ActRequest{{Key: "open-thread"}, {Key: "open-terminal", Version: first.Version + 1}, {Key: "open-terminal", Values: map[string]any{"run": "bad"}}, {Key: "terminal.new"}} {
		req.Instance = key
		if _, err := m.Act(ctx, req); err == nil {
			t.Errorf("accepted %+v", req)
		}
	}
	deny := func(ver uint64, source string) {
		t.Helper()
		if _, err := m.WatchFrontendEvents(ctx, key, ver, source); err == nil {
			t.Errorf("granted %s for version %d", source, ver)
		}
	}
	deny(first.Version, "thread")
	deny(first.Version+1, "threads")
	watch := func(ver uint64) <-chan plugin.FeedEvent {
		t.Helper()
		evs, err := m.WatchFrontendEvents(ctx, key, ver, "threads")
		if err != nil {
			t.Fatal(err)
		}
		select {
		case ev := <-evs:
			if !ev.Snapshot {
				t.Fatal("missing snapshot")
			}
		case <-time.After(3 * time.Second):
			t.Fatal("no snapshot")
		}
		return evs
	}
	closed := func(evs <-chan plugin.FeedEvent) {
		t.Helper()
		select {
		case _, ok := <-evs:
			if ok {
				t.Fatal("late event")
			}
		case <-time.After(3 * time.Second):
			t.Fatal("feed left open")
		}
	}
	evs := watch(first.Version)
	feed.emit(1)
	select {
	case ev := <-evs:
		if ev.Snapshot || !strings.Contains(string(ev.Event), "removedId") {
			t.Fatal("missing delta")
		}
	case <-time.After(3 * time.Second):
		t.Fatal("no live event")
	}
	write("ui/index.html", "second")
	if _, err := m.Restart(ctx, "demo"); err != nil {
		t.Fatal(err)
	}
	closed(evs)
	second := w.view("reloaded page", func(v *plugin.SurfaceView) bool { return v.Frontend != nil && v.Version != first.Version })
	if pg.PackageSession == "" || second.Frontend.PackageSession == "" || pg.PackageSession == second.Frontend.PackageSession {
		t.Fatal("a restart must invalidate the old package session")
	}
	if string(second.Frontend.Files[pg.Entry].Data) != "second" {
		t.Fatal("old assets")
	}
	deny(first.Version, "threads")
	evs = watch(second.Version)
	cancel()
	closed(evs)
	deny(second.Version, "threads")
	// Consent survives a daemon restart but cannot authorize a later executable.
	if err := m.Close(); err != nil {
		t.Fatal(err)
	}
	write("plugin.json", `{"name":"demo","protocol":1,"version":"1.0.1","exec":["bin/local"]}`)
	m = e.start()
	p := e.waitState("demo", plugin.StateDisabled)
	if !p.NeedsConsent || p.Enabled {
		t.Fatalf("runtime change: %+v", p)
	}
}

// Scope belongs to each surface. Opening the board from an active thread
// must not copy its context or enable the linked-only commands on the board.
func TestFrontendIndependentViews(t *testing.T) {
	e := newEnv(t, func(o *plugin.Options) {
		o.Facts = &fakeFacts{threads: map[string]plugin.ThreadFacts{"s-1": {ID: "s-1"}}}
	})
	dir := filepath.Join(e.opts.Dir, "demo")
	if err := os.MkdirAll(filepath.Join(dir, "ui"), 0755); err != nil {
		t.Fatal(err)
	}
	for path, content := range map[string]string{
		"ui/board.html": "board", "ui/thread.html": "thread",
		"plugin.json": `{"name":"demo","protocol":1,"version":"1.0.0","uiVersion":2,"permissions":{"capabilities":["background.active"],"commands":["thread.open"]},"surfaces":[
            {"id":"overview","title":"Activity","scope":"global","entry":"ui/board.html"},
            {"id":"detail","title":"Details","scope":"thread","entry":"ui/thread.html"}]}`,
	} {
		if err := os.WriteFile(filepath.Join(dir, path), []byte(content), 0644); err != nil {
			t.Fatal(err)
		}
	}
	m := e.start()
	ctx := t.Context()
	if _, err := m.Enable(ctx, "demo", true); err != nil {
		t.Fatal(err)
	}
	e.waitState("demo", plugin.StateRunning)
	see := func(surface, thread string) (string, *plugin.FrontendPage) {
		t.Helper()
		key, ch, err := m.WatchSurface(ctx, plugin.SurfaceRef{Plugin: "demo", Surface: surface, Context: command.Context{ActiveThreadID: thread}})
		if err != nil {
			t.Fatal(err)
		}
		w := watcher{t: t, key: key, ch: ch}
		return key, w.view("page", func(v *plugin.SurfaceView) bool { return v.Frontend != nil }).Frontend
	}
	key, board := see("overview", "")
	fromThread, alsoBoard := see("overview", "s-1")
	detailKey, detail := see("detail", "s-1")
	if board.BackgroundOwner != "demo" || detail.BackgroundOwner != "demo" || board.Entry != "ui/board.html" || string(board.Context) != "{}" || len(board.Actions) != 0 || key != fromThread || board != alsoBoard {
		t.Fatalf("global view %q %q: %+v", key, fromThread, board)
	}
	if detailKey == key || detail.Entry != "ui/thread.html" || !strings.Contains(string(detail.Context), "s-1") || !slices.Equal(detail.Actions, []string{"open-thread"}) {
		t.Fatalf("linked view %q: %+v", detailKey, detail)
	}
	if _, err := m.Act(ctx, plugin.ActRequest{Instance: key, Key: "open-thread", Context: command.Context{ActiveThreadID: "s-1"}}); err == nil {
		t.Fatal("a global page could invoke a linked action")
	}
}

type headlessFeed struct {
	countFeed
	events []plugin.FeedEvent
}

func (f *headlessFeed) Snapshot(context.Context, string) []plugin.FeedEvent { return f.events }

func TestHeadlessSurfaceLifetime(t *testing.T) {
	feed := &headlessFeed{}
	e := newEnv(t, func(o *plugin.Options) {
		o.Events = feed
		o.Facts = &fakeFacts{threads: map[string]plugin.ThreadFacts{"s-1": {ID: "s-1"}}}
	})
	opened := 0
	if err := e.reg.Register(command.Command{Name: "thread.open", Title: "Open", Category: "Thread", Args: []command.ArgSpec{
		{Name: "id", Type: command.String}, {Name: "focus", Type: command.Bool},
	}, Run: func(_ context.Context, c command.Context, a command.Args) (command.Result, error) {
		if c.Origin != command.OriginPlugin || a.String("id") != "s-1" {
			t.Error(c, a)
		}
		opened++
		return command.Result{}, nil
	}}); err != nil {
		t.Fatal(err)
	}
	dir := filepath.Join(e.opts.Dir, "demo")
	if err := os.MkdirAll(filepath.Join(dir, "ui"), 0700); err != nil {
		t.Fatal(err)
	}
	for path, content := range map[string]string{
		"ui/index.html": "page",
		"plugin.json":   `{"name":"demo","protocol":1,"version":"1.0.0","permissions":{"events":["threads"],"commands":["thread.open"]},"surfaces":[{"id":"detail","title":"Detail","entry":"ui/index.html"}]}`,
	} {
		if err := os.WriteFile(filepath.Join(dir, path), []byte(content), 0600); err != nil {
			t.Fatal(err)
		}
	}
	m := e.start()
	ctx := t.Context()
	if _, err := m.Enable(ctx, "demo", true); err != nil {
		t.Fatal(err)
	}
	e.waitState("demo", plugin.StateRunning)
	open := func(headless bool) (*plugin.SurfaceView, func()) {
		t.Helper()
		child, cancel := context.WithCancel(ctx)
		key, ch, err := m.WatchSurface(child, plugin.SurfaceRef{Plugin: "demo", Surface: "detail", Context: s1, Headless: headless})
		if err != nil {
			cancel()
			t.Fatal(err)
		}
		w := watcher{t: t, key: key, ch: ch, cancel: cancel}
		v := w.view("page", func(v *plugin.SurfaceView) bool { return v.Frontend != nil })
		return v, func() {
			cancel()
			for range ch {
			}
		}
	}
	v, stop := open(true)
	snapshot := func() error {
		_, err := m.FrontendSnapshot(ctx, v.Instance, v.Version, v.PreferencesID, "threads")
		return err
	}
	if _, err := m.WatchFrontendEvents(ctx, v.Instance, v.Version, "threads"); err == nil {
		t.Fatal("a one-shot inspection authorized a live subscription")
	}
	for _, tc := range []struct {
		version         uint64
		binding, source string
	}{
		{v.Version, "", "threads"}, {v.Version, "stale", "threads"}, {v.Version + 1, v.PreferencesID, "threads"}, {v.Version, v.PreferencesID, "settings"},
	} {
		if _, err := m.FrontendSnapshot(ctx, v.Instance, tc.version, tc.binding, tc.source); err == nil {
			t.Errorf("accepted %+v", tc)
		}
	}
	feed.events = []plugin.FeedEvent{
		{Source: "threads", Snapshot: true, Event: []byte(`{"part":1}`)},
		{Source: "threads", Event: []byte(`{"delta":true}`)},
		{Source: "plugin", Snapshot: true, Event: []byte(`{"unrelated":true}`)},
		{Source: "threads", Snapshot: true, Event: []byte(`{"part":2}`)},
	}
	evs, err := m.FrontendSnapshot(ctx, v.Instance, v.Version, v.PreferencesID, "threads")
	if err != nil || len(evs) != 2 || string(evs[1]) != `{"part":2}` {
		t.Fatal(evs, err)
	}
	feed.events[0].Event = make([]byte, 2<<20)
	if err := snapshot(); err == nil {
		t.Fatal("oversized snapshot")
	}
	feed.events = nil
	if err := snapshot(); err != nil {
		t.Fatal(err)
	}
	stop()
	if err := snapshot(); err == nil {
		t.Fatal("idle page authorized a snapshot")
	}
	act := plugin.ActRequest{Instance: v.Instance, Version: v.Version, Key: "open-thread"}
	if _, err := m.Act(ctx, act); err != nil || opened != 1 {
		t.Fatal(err, opened)
	}
	again, stop := open(true)
	stop()
	if again.Version != v.Version {
		t.Fatalf("second CLI call changed version %d -> %d", v.Version, again.Version)
	}
	mounted, stop := open(false)
	events, err := m.WatchFrontendEvents(ctx, mounted.Instance, mounted.Version, "threads")
	if err != nil {
		t.Fatal(err)
	}
	stop()
	for range events {
	}
	if _, err := m.Act(ctx, act); err == nil {
		t.Fatal("accepted an action after the last document closed")
	}
	reopened, stop := open(true)
	defer stop()
	if reopened.Version == mounted.Version {
		t.Fatal("reused version after releasing a mounted page")
	}
}
