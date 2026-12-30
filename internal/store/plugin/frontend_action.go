package plugin

import (
	"crypto/rand"
	"fmt"
	"sync"

	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// Each installed, mounted page owns this set. Closing its watch or
// replacing its package discards all outstanding approvals. A slot is
// either running (no question), or waiting for exactly one answer, for as
// long as the user takes: the daemon's question tells it the no when the
// question ends unanswered (api.pageAsks).
type frontendActions struct {
	mu     sync.Mutex
	active map[string]actionSlot // by PageAction.Key
}

type actionSlot struct {
	question *FrontendConfirmation
}

// begin admits a call of an action, or the user's answer to its question. It refuses a
// duplicate click as well as a duplicate answer, and an answer to a call that differs from the
// one the user was asked about. It returns what to run, nil if the user said no, and how to
// tell that it ended, with a question or without.
func (a *frontendActions) begin(req FrontendCall, act *PageAction) (*PageAction, func(*FrontendConfirmation), error) {
	key := act.Key()
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.active == nil {
		a.active = make(map[string]actionSlot)
	}
	s, found := a.active[key]
	switch {
	case req.ConfirmationID != "":
		if s.question == nil || s.question.ID != req.ConfirmationID {
			return nil, nil, fmt.Errorf("%w: approval ended or does not match this action", ErrFailedPrecondition)
		}
		if !req.Approved {
			delete(a.active, key)
			return nil, nil, nil
		}
		act = s.question.Yes
	case found:
		return nil, nil, fmt.Errorf("%w: %w", ErrFailedPrecondition, pageapi.Errorf(pageapi.Unavailable, "this action is already in progress"))
	case len(a.active) >= 8:
		return nil, nil, fmt.Errorf("%w: %w", ErrFailedPrecondition, pageapi.Errorf(pageapi.TooMany, "too many pending actions"))
	}
	a.active[key] = actionSlot{}
	return act, func(q *FrontendConfirmation) {
		a.mu.Lock()
		defer a.mu.Unlock()
		if q == nil {
			delete(a.active, key)
			return
		}
		q.ID = rand.Text()
		a.active[key] = actionSlot{question: q}
	}, nil
}

// asking says whether one of the page's actions waits for the user's answer to its question.
func (a *frontendActions) asking() bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	for _, s := range a.active {
		if s.question != nil {
			return true
		}
	}
	return false
}
