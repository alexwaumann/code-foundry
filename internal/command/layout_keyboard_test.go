package command_test

import (
	"testing"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/command"
	layoutstore "github.com/alexwaumann/code-foundry/internal/store/layout"
)

// A commit names the tab the keyboard goes to (Event.Keyboard) only when a call that may take the
// user's focus made it and no window's own controls did: the windows move the keyboard for those
// alone. A focus that moves by itself (a closing tab, an open without focus) names none.
func TestLayoutKeyboardFollowsOnlyCallsThatTakeTheFocus(t *testing.T) {
	fromPageClick := fromApp
	fromPageClick.Origin = command.OriginPage
	fromPageClick.AfterClick = true
	tests := []struct {
		name string
		uctx command.Context
		verb string
		args map[string]string
		want string
	}{
		{"the user's CLI focuses a tab", fromCLI, "tab.focus", map[string]string{"tab": "t-prs"}, "t-prs"},
		{"the user's CLI focuses a pane", fromCLI, "pane.focus", map[string]string{"pane": "p-right"}, "t-diff"},
		{"the user's CLI opens a thread", fromCLI, "thread.open", map[string]string{"thread": "s-bbbb00000002"}, "new"},
		{"the user's CLI switches spaces", fromCLI, "space.focus", map[string]string{"space": "Two"}, "t-proj"},
		{"a thread's CLI with --focus", fromThread, "tab.focus", map[string]string{"tab": "t-prs", "focus": "true"}, "t-prs"},
		{"a page just after a click", fromPageClick, "thread.open", map[string]string{"thread": "s-bbbb00000002", "focus": "true"}, "new"},
		{"the window's own controls", fromApp, "tab.focus", map[string]string{"tab": "t-prs"}, ""},
		{"a thread's CLI without --focus", fromThread, "thread.open", map[string]string{"thread": "s-bbbb00000002"}, ""},
		{"the user's CLI with --focus=false", fromCLI, "thread.open", map[string]string{"thread": "s-bbbb00000002", "focus": "false"}, ""},
		{"a tab that closes", fromCLI, "tab.close", map[string]string{"tab": "t-a"}, ""},
		{"a pane that closes", fromCLI, "pane.close", map[string]string{"pane": "p-left"}, ""},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			f := newLayoutFixture(t)
			sub := bus.Subscribe[layoutstore.Event](f.store.Bus(), 16)
			defer sub.Close()
			f.must(t, tc.uctx, tc.verb, tc.args)
			var got []string
			for len(sub.C()) > 0 {
				got = append(got, (<-sub.C()).Keyboard)
			}
			if len(got) == 0 {
				t.Fatalf("%s made no commit", tc.verb)
			}
			last := got[len(got)-1]
			want := tc.want
			if want == "new" {
				// The thread's new tab, which the commit focused.
				_, _, tb := f.state().FindTab(last)
				if tb == nil || tb.Thread != "s-bbbb00000002" {
					t.Fatalf("Keyboard = %q, want the new tab of s-bbbb00000002", last)
				}
				return
			}
			if last != want {
				t.Fatalf("Keyboard = %q, want %q (commits %q)", last, want, got)
			}
		})
	}
}
