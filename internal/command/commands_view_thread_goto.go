package command

import (
	"context"
	"reflect"
)

// ViewThreadGoto is the ShowView name of thread.goto: the palette's Go to Thread page
// (docs/notes/palette-go-to-thread.md), an action on per-window GUI state like ViewSearch.
// Every window opens it over whatever it shows.
const ViewThreadGoto = "thread.goto"

// threadGotoCommand is thread.goto. The GUI presents it in the window (keys/bindings.ts):
// a quick switcher over every thread that is not archived, whose Enter opens the thread as
// a sidebar row does. It has no chord: the palette lists it. The CLI's reaches every window
// through ShowView; agents find threads with thread.list and thread.search.
func (d ViewDeps) threadGotoCommand() Command {
	return Command{
		Name:        "thread.goto",
		JSON:        reflect.TypeFor[EmitResult](),
		Title:       "Go to Thread",
		Description: "Jump to a thread by name, project or linked pull request number: every thread that is not archived, the current space's first, snoozed ones last.",
		Category:    "View",
		Run: func(_ context.Context, uctx Context, _ Args) (Result, error) {
			return EmitTo(d.Emitter, showViewIntent(ViewThreadGoto, nil)).CLIResult(uctx), nil
		},
	}
}
