package commandtest

import (
	"context"

	"github.com/alexwaumann/code-foundry/internal/command"
)

// PassUpQuestion is a call of Thread.PassUp.
type PassUpQuestion struct {
	LeadThreadID, WorkerID, RequestID string
}

// PassUp records the request and answers Current as the worker; PassUpAsk says it was a
// thread ask, PassUpPermission a permission prompt.
func (s *Thread) PassUp(_ context.Context, leadThreadID, workerID, requestID string) (*command.PassUpQuestionResult, error) {
	if err := s.do(PassUpQuestion{leadThreadID, workerID, requestID}); err != nil {
		return nil, err
	}
	return &command.PassUpQuestionResult{Worker: s.current(workerID), ThreadAsk: s.PassUpAsk, Permission: s.PassUpPermission, Question: "Which?"}, nil
}
