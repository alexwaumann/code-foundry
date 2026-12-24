package commandtest

import (
	"context"
	"errors"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
)

// StopThreadShell is a call of Thread.StopShell.
type StopThreadShell struct {
	ThreadID, TaskID string
}

// StopShell returns Current.
func (s *Thread) StopShell(_ context.Context, threadID, taskID string) (*v1.Thread, error) {
	if err := s.do(StopThreadShell{threadID, taskID}); err != nil {
		return nil, err
	}
	return s.current(threadID), nil
}

// StopThreadWaiting is a call of Thread.StopWaiting.
type StopThreadWaiting struct {
	ThreadID string
	Shells   bool
}

// StopWaiting returns Current.
func (s *Thread) StopWaiting(_ context.Context, threadID string, shells bool) (*command.StopThreadWaitingResult, error) {
	if err := s.do(StopThreadWaiting{threadID, shells}); err != nil {
		return nil, err
	}
	if s.StopWaitingErr != nil {
		return nil, s.StopWaitingErr
	}
	return &command.StopThreadWaitingResult{Thread: s.current(threadID)}, nil
}

// ClearSnoozeEnded is a call of Thread.ClearSnoozeEnded.
type ClearSnoozeEnded struct {
	ID string
}

// ClearSnoozeEnded returns Current, idle "at prompt" and cleared when it was needs
// attention "snooze ended"; otherwise as it is, not cleared. It fails for an id in FailIDs.
func (s *Thread) ClearSnoozeEnded(_ context.Context, id string) (*command.ClearSnoozeEndedResult, error) {
	if err := s.do(ClearSnoozeEnded{id}); err != nil {
		return nil, err
	}
	if err := s.FailIDs[id]; err != nil {
		return nil, err
	}
	cur := s.current(id)
	if cur.GetStatus() != v1.ThreadStatus_THREAD_STATUS_NEEDS_ATTENTION || cur.GetStatusReason() != "snooze ended" {
		return &command.ClearSnoozeEndedResult{Thread: cur}, nil
	}
	cur.Status, cur.StatusReason = v1.ThreadStatus_THREAD_STATUS_IDLE, "at prompt"
	return &command.ClearSnoozeEndedResult{Thread: cur, Cleared: true}, nil
}

// MarkUnread is a call of Thread.MarkUnread.
type MarkUnread struct {
	ID string
}

// MarkUnread returns Current, needs attention "finished" when it was idle "at prompt";
// FailedPrecondition otherwise, as the daemon. It fails for an id in FailIDs.
func (s *Thread) MarkUnread(_ context.Context, id string) (*v1.Thread, error) {
	if err := s.do(MarkUnread{id}); err != nil {
		return nil, err
	}
	if err := s.FailIDs[id]; err != nil {
		return nil, err
	}
	cur := s.current(id)
	if cur.GetStatus() != v1.ThreadStatus_THREAD_STATUS_IDLE || cur.GetStatusReason() != "at prompt" {
		return nil, connect.NewError(connect.CodeFailedPrecondition, errors.New("thread is not idle at its prompt"))
	}
	cur.Status, cur.StatusReason = v1.ThreadStatus_THREAD_STATUS_NEEDS_ATTENTION, "finished"
	return cur, nil
}
