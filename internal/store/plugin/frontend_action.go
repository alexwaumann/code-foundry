package plugin

import (
	"crypto/rand"
	"encoding/json"
	"fmt"
	"maps"
	"sync"
	"time"
)

// FrontendConfirmation goes only to the shell. A page sees the eventual result.
// Keep any registry bind arguments here, outside the wire response.
type FrontendConfirmation struct {
	ID, Caller, Title, Message, Label, Tone string
	bind                                    map[string]string
}

type confirmationMode int

const (
	handoff confirmationMode = iota // executables and headless callers
	inWindow
	approvedInWindow
)

// Each installed, mounted page owns this set. Closing its watch or
// replacing its package discards all outstanding approvals. A slot is
// either running (no question), or waiting for exactly one answer.
type frontendActions struct {
	mu     sync.Mutex
	active map[actionKey]actionSlot
}

type actionKey struct {
	version       uint64
	command, args string
}

type actionSlot struct {
	question *FrontendConfirmation
	expires  time.Time
}

// begin checks duplicate clicks as well as duplicate replies. Canonicalize
// the validated registry arguments (including the host-supplied target).
// A changed target cannot consume a pending approval.
func (a *frontendActions) begin(req FrontendCall, args map[string]string, now time.Time) (confirmationMode, func(*FrontendConfirmation), error) {
	raw, err := json.Marshal(args)
	if err != nil {
		return 0, nil, err
	}
	key := actionKey{req.Version, req.Command, string(raw)}
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.active == nil {
		a.active = make(map[actionKey]actionSlot)
	}
	for k, s := range a.active {
		if s.question != nil && !now.Before(s.expires) {
			delete(a.active, k)
		}
	}
	s, found := a.active[key]
	mode := inWindow
	switch {
	case req.ConfirmationID != "":
		if s.question == nil || s.question.ID != req.ConfirmationID {
			return 0, nil, fmt.Errorf("%w: approval expired or does not match this action", ErrFailedPrecondition)
		}
		if !req.Approved {
			delete(a.active, key)
			return 0, nil, nil
		}
		maps.Copy(args, s.question.bind)
		mode = approvedInWindow
	case found:
		return 0, nil, fmt.Errorf("%w: this action is already in progress", ErrFailedPrecondition)
	case len(a.active) >= 8:
		return 0, nil, fmt.Errorf("%w: too many pending actions", ErrFailedPrecondition)
	}
	a.active[key] = actionSlot{}
	return mode, func(q *FrontendConfirmation) {
		a.mu.Lock()
		defer a.mu.Unlock()
		if q == nil {
			delete(a.active, key)
			return
		}
		q.ID = rand.Text()
		a.active[key] = actionSlot{question: q, expires: now.Add(2 * time.Minute)}
	}, nil
}
