package commandtest

import (
	"context"

	"github.com/alexwaumann/code-foundry/internal/command"
)

// AskThread is a call of Thread.Ask.
type AskThread struct {
	ID, Question, Assuming string
}

// Ask records the request and answers Current as the creator; AskRepeated says the
// question was just asked.
func (s *Thread) Ask(_ context.Context, id, question, assuming string) (*command.AskThreadResult, error) {
	if err := s.do(AskThread{id, question, assuming}); err != nil {
		return nil, err
	}
	return &command.AskThreadResult{Creator: s.current("s-lead"), Repeated: s.AskRepeated}, nil
}
