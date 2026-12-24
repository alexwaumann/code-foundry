package command

import (
	"context"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
)

// ClearSnoozeEndedResult is what Thread.ClearSnoozeEnded gives.
type ClearSnoozeEndedResult struct {
	Thread *v1.Thread
	// The thread was woken and is now idle; false when there was nothing to clear.
	Cleared bool
}

// UnsnoozeBackend is what thread.snooze --snoozed=false needs beside Snooze of internal/api's Thread.
type UnsnoozeBackend interface {
	ClearSnoozeEnded(ctx context.Context, id string) (*ClearSnoozeEndedResult, error)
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
