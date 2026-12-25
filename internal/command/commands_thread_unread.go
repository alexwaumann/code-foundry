package command

import (
	"context"
	"reflect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// thread.unread: "Mark as Unread". An idle thread goes back to the Done a turn that
// ended unseen leaves (needs attention "finished"), so the user comes back to it.
//
// Available wherever a thread is, like thread.pin and thread.interrupt: the window's
// command list is fetched when the context changes, not when the thread's status does,
// so a status rule here would leave the chord bound or unbound by a stale reading. The
// daemon refuses anything but an idle thread at its prompt (FAILED_PRECONDITION, saying
// why), and the GUI's menus and palette offer it by their own fresh copy of the rule
// (gui/frontend/src/lib/markUnread.ts).
//
// With ids it marks several (commands_thread_bulk.go), past one the daemon refuses: the
// sidebar's bulk menu, which offers it only when every selected thread can be marked.

// UnreadBackend is what thread.unread needs of internal/api's Thread.
type UnreadBackend interface {
	MarkUnread(ctx context.Context, id string) (*v1.Thread, error)
}

func threadUnread(b ThreadBackend) Command {
	return Command{
		Name: "thread.unread",
		Page: &PageAction{Changes: []string{"thread.list"}},
		JSON: reflect.TypeFor[pageapi.ThreadBatch](),
		// The user's own attention: no agent needs it.
		NoIndex: true,
		Title:   "Mark as Unread",
		Description: "Mark an idle thread unread: it shows Done again, as after a turn you have not seen, until you open or focus it, " +
			"or a message or a new turn clears it. Only for a thread idle at its prompt (not working, asking, in error, archived, snoozed or saved).",
		Category:    "Thread",
		Keybindings: []string{"cmd+shift+u"},
		Args:        []ArgSpec{threadsArg()},
		When:        hasThreadOrCLI,
		Run: func(ctx context.Context, c Context, a Args) (Result, error) {
			ids, err := targetThreads(c, a)
			if err != nil {
				return Result{}, err
			}
			if len(ids) > 1 {
				return unreadThreads(ctx, b, ids), nil
			}
			s, err := b.MarkUnread(ctx, ids[0])
			if err != nil {
				return Result{}, err
			}
			return Result{Message: "marked thread " + threadLabel(s) + " unread", JSON: oneThread(s.GetId())}, nil
		},
	}
}

// unreadThreads is thread.unread given several threads: "marked 2 threads unread: a, b", and the ones the
// daemon refused with why (eachThread).
func unreadThreads(ctx context.Context, b ThreadBackend, ids []string) Result {
	res := eachThread(ctx, ids, "marked", func(ctx context.Context, id string) error {
		_, err := b.MarkUnread(ctx, id)
		return err
	})
	return afterCount(res, "marked", " unread")
}
