package command

import (
	"context"
	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"reflect"

	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// ClearSnoozeEndedResult is what Thread.ClearSnoozeEnded gives.
type ClearSnoozeEndedResult struct {
	Thread *v1.Thread
	// The thread was woken and is now idle; false when there was nothing to clear.
	Cleared bool
}

// UnsnoozeBackend is what thread.unsnooze needs beside Snooze of internal/api's Thread.
type UnsnoozeBackend interface {
	ClearSnoozeEnded(ctx context.Context, id string) (*ClearSnoozeEndedResult, error)
}

// threadUnsnooze is thread.unsnooze: nothing is left of a thread's snooze. One still snoozed
// or saved for later comes back to the list. One whose snooze ended needs attention "snooze
// ended" until the user sends, snoozes again or archives: it stays where it is, idle at its
// prompt.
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
	ended, err := b.ClearSnoozeEnded(ctx, id)
	if err != nil {
		return "", err
	}
	if ended.Cleared {
		return "cleared snooze ended on thread " + threadLabel(ended.Thread), nil
	}
	res, err := b.Snooze(ctx, SnoozeThreadParams{ID: id, ByThreadID: askingThread(c)})
	if err != nil {
		return "", err
	}
	return "unsnoozed thread " + threadLabel(res.Thread), nil
}
