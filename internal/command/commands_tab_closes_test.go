package command_test

import (
	"context"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/command"
	core "github.com/alexwaumann/code-foundry/internal/layout"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// Whether a new linked tab closes with its thread: the user's new linked tab while its thread's tab is not open starts off;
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
			id := res.JSON.(pageapi.Terminal).ID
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
