package command_test

import (
	"context"
	"errors"
	"testing"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	core "github.com/alexwaumann/code-foundry/internal/layout"
)

// tab.closes-with-thread sets or toggles a linked tab's switch (docs/notes/tab-closes-with-thread.md);
// a thread's own tab has none, and from inside a thread the tab must be named.
func TestTabClosesWithThread(t *testing.T) {
	f := newLayoutFixture(t)
	stays := func() bool { _, _, tb := f.state().FindTab("t-diff"); return tb.Stays }
	for _, step := range []struct {
		args map[string]string
		want bool
	}{
		{map[string]string{"tab": "t-diff"}, true},                // toggles off
		{map[string]string{"tab": "t-diff"}, false},               // and on again
		{map[string]string{"tab": "t-diff", "on": "false"}, true}, // set off
		{map[string]string{"tab": "t-diff", "on": "false"}, true}, // set off again: unchanged
		{map[string]string{"tab": "t-diff", "on": "true"}, false}, // set on
	} {
		f.must(t, fromCLI, "tab.closes-with-thread", step.args)
		if got := stays(); got != step.want {
			t.Fatalf("after %v: stays %v, want %v", step.args, got, step.want)
		}
	}
	if _, err := f.run(t, fromCLI, "tab.closes-with-thread", map[string]string{"tab": "t-a"}); connect.CodeOf(err) != connect.CodeInvalidArgument {
		t.Errorf("a thread's own tab: %v, want invalid argument", err)
	}
	if _, err := f.run(t, fromThread, "tab.closes-with-thread", nil); !errors.Is(err, command.ErrInvalidArgs) {
		t.Errorf("from a thread with no tab: %v", err)
	}
}

// The starting value: the user's new linked tab while its thread's tab is not open starts off;
// the thread's own call, or the user's while the thread is open, starts on.
func TestClosesWithThreadStartingValue(t *testing.T) {
	for _, tc := range []struct {
		name   string
		uctx   command.Context
		closed bool
		want   bool
	}{
		{"the user, thread open", fromApp, false, false},
		{"the user, thread closed", fromApp, true, true},
		{"the thread itself, its tab closed", command.Context{Origin: command.OriginCLI, ActiveThreadID: threadA}, true, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := newTermLayoutFixture(t)
			if tc.closed {
				if _, err := f.store.Apply(context.Background(), &core.CloseThread{Thread: threadA}, layoutApply()); err != nil {
					t.Fatal(err)
				}
			}
			res, err := f.run(t, tc.uctx, "terminal.new", nil)
			if err != nil {
				t.Fatal(err)
			}
			id := res.JSON.(*v1.Terminal).GetId()
			var got *core.Tab
			for _, sp := range f.state().Spaces {
				for _, p := range core.Panes(sp.Root) {
					for _, tb := range p.Tabs {
						if tb.Params[core.TerminalParam] == id {
							got = tb
						}
					}
				}
			}
			if ts := f.state().Threads[threadA]; got == nil && ts != nil && ts.Remembered != nil {
				for _, rt := range ts.Remembered.Tabs { // the thread's own call, while it is not on screen
					if rt.Tab.Params[core.TerminalParam] == id {
						got = rt.Tab
					}
				}
			}
			if got == nil || got.Stays != tc.want {
				t.Errorf("tab %+v, want stays %v", got, tc.want)
			}
		})
	}
}
