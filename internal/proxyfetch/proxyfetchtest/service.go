// Package proxyfetchtest provides an in-process service for credential lifecycle tests.
package proxyfetchtest

import (
	"context"
	"errors"

	"github.com/alexwaumann/code-foundry/internal/proxyfetch"
)

type Service struct {
	Owner, Origin, Token    string
	Calls                   int
	BeforeRead, BeforeReply func()
}

func (s *Service) BearerJSON(ctx context.Context, owner, origin, target string, load proxyfetch.LoadBearer) (proxyfetch.ServiceResult, error) {
	s.Calls++
	if owner != s.Owner || origin != s.Origin || target != s.Origin+"/items" {
		return proxyfetch.ServiceResult{}, errors.New("wrong service or owner")
	}
	if s.BeforeRead != nil {
		s.BeforeRead()
	}
	value, err := load(ctx)
	if err != nil || value != s.Token {
		return proxyfetch.ServiceResult{}, errors.New("wrong credential")
	}
	if s.BeforeReply != nil {
		s.BeforeReply()
	}
	return proxyfetch.ServiceResult{Status: 200, JSON: `{"count":3}`}, nil
}
