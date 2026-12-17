package command

import (
	"context"

	core "github.com/alexwaumann/code-foundry/internal/layout"
)

// closesWithThreadCommand is tab.closes-with-thread: a linked tab's "Closes with thread"
// switch (docs/notes/tab-closes-with-thread.md). The row under a linked tab's strip and the
// tab's context menu run it.
func (l layout) closesWithThreadCommand() Command {
	return Command{
		Name: "tab.closes-with-thread", Title: "Closes with Thread", Category: layoutCategory,
		JSON: layoutJSON,
		Description: "Set whether a tab linked to a thread closes and comes back with that thread (on, the default for a " +
			"tab opened while its thread is open) or stays where it is when the thread closes (off: still linked). " +
			"Without --on it toggles. A thread's own tab and an unlinked tab have no such switch.",
		Args: []ArgSpec{
			positional(tabIDArg("The linked tab (default: the focused one; from inside a thread, required)")),
			{Name: "on", Type: Bool, Description: "On (true) or off (false); default: the opposite of now"},
		},
		NoPalette: true, NoKeybinding: true, NoIndex: true,
		Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
			snap, err := l.state()
			if err != nil {
				return Result{}, err
			}
			_, _, tb, err := l.tab(snap.State, uctx, a, "tab")
			if err != nil {
				return Result{}, err
			}
			on := tb.Stays // toggle: off now means on next
			if a.Has("on") {
				on = a.Bool("on")
			}
			c, err := l.apply(ctx, &core.SetClosesWithThread{Tab: tb.ID, On: on}, !uctx.FromUser())
			if err != nil {
				return Result{}, err
			}
			msg := "tab " + tb.ID + " now closes with its thread"
			if !on {
				msg = "tab " + tb.ID + " now stays open when its thread closes"
			}
			return layoutResult(uctx, c, msg), nil
		},
	}
}
