package plugin_test

import (
	"context"
	"fmt"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
)

// The window may load a page's document at the press that opens its tab, before
// the act has answered (pagePreload.ts). Such a page has no tab yet, and the daemon takes no call
// from it: not with the very instance, version and binding that its tab's page will have, and not
// while another page of the same package is open. Its tab's view opening is what makes it a page.
func TestNoCallsBeforeTheTabOpens(t *testing.T) { onBothPages(t, testNoCallsBeforeTheTabOpens) }

func testNoCallsBeforeTheTabOpens(t *testing.T, backend bool) {
	e := newEnv(t, func(o *plugin.Options) {
		o.Facts = &fakeFacts{threads: map[string]plugin.ThreadFacts{"s-1": {ID: "s-1"}}}
		o.Emitter = &commandtest.Emitter{Delivered: 1, OpenWindows: 1}
		o.Providers = appActions(t)
	})
	pins := 0
	if err := e.reg.RegisterAll(command.Command{Name: "thread.pin", Title: "Pin", Category: "Thread",
		Args: []command.ArgSpec{{Name: "thread", Type: command.String, Context: command.ContextThread, Required: true}, {Name: "pinned", Type: command.Bool}},
		Run: func(context.Context, command.Context, command.Args) (command.Result, error) {
			pins++
			return command.Result{Message: "pinned"}, nil
		}}); err != nil {
		t.Fatal(err)
	}
	e.backend = backend
	board, detail, w, call := e.frontendCalls()
	ctx := t.Context()
	pin := func(page plugin.FrontendCall, want error) { call(page, false, "thread.pin", `{"pinned":true}`, want) }
	mounted := func(page plugin.FrontendCall) bool {
		_, err := e.m.MountedPage(page)
		return err == nil
	}
	sessions := 0
	watches := func(page plugin.FrontendCall) bool {
		page.ReadOnly = true
		// A name of its own each time, as the window gives: the one before is free only some time
		// after its cancel.
		sessions++
		c, cancel := context.WithCancel(ctx)
		defer cancel()
		_, err := e.m.WatchFrontendResources(c, page, fmt.Sprintf("s-%d", sessions))
		return err == nil
	}
	pin(detail, nil)
	if !mounted(detail) || !watches(detail) {
		t.Fatal("the open tab's page is not taken")
	}

	// The tab goes: its page is now as one loaded for it would be before its tab opens.
	w.cancel()
	for range w.ch {
	}
	// Refused before any of it ran.
	pin(detail, plugin.ErrNotRun)
	if mounted(detail) || watches(detail) {
		t.Fatal("a page with no open tab is taken")
	}
	// The window's load ahead of the same surface (SurfaceRef.ahead): the package part alone, and
	// it opens nothing that a call can be made with. A page with a backend has no package to load.
	ahead, err := e.m.PackageAhead("demo", "detail")
	if backend && err == nil {
		t.Fatal("a page with a backend loads ahead")
	}
	if !backend && (err != nil || ahead.Entry != "ui/index.html" || len(ahead.Files) == 0 || ahead.PackageSession == "" || ahead.Context != nil) {
		t.Fatalf("load ahead: %+v, %v", ahead, err)
	}
	if _, err := e.m.PackageAhead("demo", "nope"); err == nil {
		t.Fatal("a surface the plugin does not have loads ahead")
	}
	pin(detail, plugin.ErrNotRun)
	if mounted(detail) || watches(detail) {
		t.Fatal("a load ahead made a page that calls are taken from")
	}
	// The package runs, and a page of it is open in another tab: that changes nothing.
	if !mounted(board) {
		t.Fatal("the other tab's page went too")
	}
	pins0 := pins

	// The tab opens again: the same binding, and only now are its calls taken.
	again, _ := e.openPage("detail", "s-1")
	if again.Instance != detail.Instance || again.Binding != detail.Binding {
		t.Fatalf("the tab's page is not the one the earlier calls named: %+v, %+v", again, detail)
	}
	if pins != pins0 {
		t.Fatal("a call before the tab opened ran")
	}
	pin(again, nil)
	if !mounted(again) || !watches(again) {
		t.Fatal("the opened tab's page is not taken")
	}
}
