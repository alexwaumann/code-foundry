package command

import (
	"context"
	"reflect"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// UnsnoozeBackend is the slice of ThreadService thread.unsnooze needs beside Snooze.
type UnsnoozeBackend interface {
	ClearSnoozeEnded(context.Context, *connect.Request[v1.ClearSnoozeEndedRequest]) (*connect.Response[v1.ClearSnoozeEndedResponse], error)
}

// threadUnsnooze is thread.unsnooze: nothing is left of a thread's snooze. One still snoozed
// or saved for later comes back to the list. One whose snooze ended needs attention "snooze
// ended" until the user sends, snoozes again or archives (docs/notes/clear-woken-thread.md):
// it stays where it is, idle at its prompt.
func threadUnsnooze(b ThreadBackend, idArg ArgSpec) Command {
	return Command{
		Name:  "thread.unsnooze",
		JSON:  reflect.TypeFor[pageapi.ThreadBatch](),
		Title: "Unsnooze Thread",
		Description: "End a thread's snooze or save: it is back in the list with its tabs. " +
			"Clears \"snooze ended\" from one that already woke.",
		Category:     "Thread",
		NoKeybinding: true,
		Args:         []ArgSpec{positional(optionalID(idArg)), threadIDsArg},
		When:         hasThreadOrCLI,
		Run: func(ctx context.Context, c Context, a Args) (Result, error) {
			ids, err := targetThreads(a)
			if err != nil {
				return Result{}, err
			}
			if a.Has("ids") {
				return eachThread(ctx, ids, "unsnoozed", func(ctx context.Context, id string) error {
					_, err := unsnooze(ctx, b, c, id)
					return err
				}), nil
			}
			msg, err := unsnooze(ctx, b, c, ids[0])
			if err != nil {
				return Result{}, err
			}
			return Result{Message: msg, JSON: oneThread(ids[0])}, nil
		},
	}
}

// unsnooze ends what is left of thread id's snooze and says what that was. The mark goes first:
// a thread that has it is no longer snoozed.
func unsnooze(ctx context.Context, b ThreadBackend, c Context, id string) (string, error) {
	ended, err := b.ClearSnoozeEnded(ctx, connect.NewRequest(&v1.ClearSnoozeEndedRequest{Id: id}))
	if err != nil {
		return "", err
	}
	if ended.Msg.GetCleared() {
		return "cleared snooze ended on thread " + threadLabel(ended.Msg.GetThread()), nil
	}
	res, err := b.Snooze(ctx, connect.NewRequest(&v1.SnoozeThreadRequest{Id: id, ByThreadId: askingThread(c)}))
	if err != nil {
		return "", err
	}
	return "unsnoozed thread " + threadLabel(res.Msg.GetThread()), nil
}
