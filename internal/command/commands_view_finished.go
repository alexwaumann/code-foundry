package command

import (
	"context"
	"reflect"
)

// ViewFinishedNext is the ShowView name that opens the unread thread whose status changed
// last, in any space: an unseen finished turn or a call that does not block (a woken snooze,
// a notification), never a blocked ask (Needs you's). Its space is shown and its tab focused
// or opened, as a sidebar row's click does; nothing when no thread is unread. An action on
// per-window GUI state like ViewNeedsNext.
const ViewFinishedNext = "finished.next"

// finishedNextCommand is thread.finished.next: the thread that finished while the user was
// elsewhere, on cmd+shift+b. Opening it clears it, so the next press goes to the next one. A
// window presents its own chord, palette row and menu item locally
// (gui/frontend/src/keys/bindings.ts commandPresenters); the CLI's reaches every window
// through ShowView.
func (d ViewDeps) finishedNextCommand() Command {
	return Command{
		Name:        "thread.finished.next",
		JSON:        reflect.TypeFor[EmitResult](),
		Title:       "Next Finished Thread",
		Description: "Open the thread that finished most recently and you have not seen, in any space: its space is shown and its tab focused.",
		Category:    "View",
		// The user's own attention: an agent has no use for it.
		NoIndex:     true,
		Keybindings: []string{"cmd+shift+b"},
		// cmd+shift+b was free: a user's override already on it keeps it.
		KeybindingsYield: true,
		Run: func(_ context.Context, uctx Context, _ Args) (Result, error) {
			return EmitTo(d.Emitter, showViewIntent(ViewFinishedNext, nil)).CLIResult(uctx), nil
		},
	}
}
