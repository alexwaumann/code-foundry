package command

import (
	"context"
	"reflect"
)

// threadNextCommand is thread.next: go to the next thread in the sidebar (back: the one above),
// or among those waiting for the user, or among the finished ones not seen yet; its rows have
// the titles and chords of each. A window presents its own chord, palette row and menu item locally
// (gui/frontend/src/keys/bindings.ts commandPresenters), since the order is the one its sidebar
// shows (collapsed sections, the rail) and waiting opens its Needs you popup; the CLI's reaches
// every window through ShowView.
func (d ViewDeps) threadNextCommand() Command {
	return Command{
		Name:        "thread.next",
		JSON:        reflect.TypeFor[EmitResult](),
		Title:       "Next Thread",
		Description: "Go to the next thread: the one below in the sidebar (back: above), or with among waiting the next waiting on you (its Needs you popup), with among done the one whose turn ended most recently and you have not seen.",
		Category:    "View",
		// cmd+shift+] is `tab.focus next`, cmd+shift+[ `tab.focus previous`.
		Rows: []Row{
			{Args: map[string]string{"back": "true"}, Title: "Previous Thread", Description: "Select the thread above the current one in the sidebar."},
			// cmd+shift+n was free, cmd+shift+b too: a user's override already on one keeps it.
			{Args: map[string]string{"among": "waiting"}, Title: "Next Thread Needing You", Keybindings: []string{"cmd+shift+n"}, KeybindingsYield: true,
				Description: "Open the Needs you popup of the next thread waiting on you: a question, a permission or a plan to approve."},
			{Args: map[string]string{"among": "done"}, Title: "Next Finished Thread", Keybindings: []string{"cmd+shift+b"}, KeybindingsYield: true,
				Description: "Open the thread that finished most recently and you have not seen, in any space: its space is shown and its tab focused."},
		},
		Args: []ArgSpec{
			{Name: "among", Type: Enum, Enum: []string{"list", "waiting", "done"}, Positional: true,
				Description: "list: the sidebar (default); waiting: threads waiting on you; done: threads whose turn ended and you have not seen"},
			{Name: "back", Type: Bool, Description: "With list: the thread above instead"},
		},
		Run: func(_ context.Context, uctx Context, a Args) (Result, error) {
			view := ViewThreadNext
			switch among := a.String("among"); {
			case a.Bool("back") && among != "" && among != "list":
				return Result{}, InvalidArg("back", "back goes with the sidebar's list, not %s", among)
			case a.Bool("back"):
				view = ViewThreadPrevious
			case among == "waiting":
				view = ViewNeedsNext
			case among == "done":
				view = ViewFinishedNext
			}
			return EmitTo(d.Emitter, showViewIntent(view, nil)).CLIResult(uctx), nil
		},
	}
}
