package command

import (
	"context"
)

// threadPin is thread.pin: pin a thread to the top of the GUI's thread list, or unpin
// it with --pinned=false. It sets, as thread.archive does, so that the palette and a
// page say which; the GUI's menus pass the opposite of the thread's pin. Its undo gives back
// the pin, and the snooze that pinning ended (commands_thread_snooze_undo.go). Pinned threads
// keep their creation order, so pinning one again puts it back in its place.
func threadPin(b ThreadBackend) Command {
	return Command{
		Name:        "thread.pin",
		JSON:        NoJSON,
		Title:       "Pin or Unpin Thread",
		Description: "Pin a thread to the top of the thread list, or unpin it.",
		Category:    "Thread",
		Args: []ArgSpec{
			positional(threadArg()),
			{Name: "pinned", Type: Bool, Default: "true", Description: "Pin (default) or unpin (false)"},
		},
		When: hasThread,
		Undo: remindedUndo(b, pinUndoPlan(b), pinWayBack),
		Run: func(ctx context.Context, c Context, a Args) (Result, error) {
			ctx, _, _, err := undoingReminded(ctx)
			if err != nil {
				return Result{}, err
			}
			s, err := b.Pin(ctx, a.String("thread"), a.Bool("pinned"), askingThread(c))
			if err != nil {
				return Result{}, err
			}
			verb := "unpinned"
			if s.GetPinned() {
				verb = "pinned"
			}
			return Result{Message: verb + " thread " + threadLabel(s)}, nil
		},
	}
}
