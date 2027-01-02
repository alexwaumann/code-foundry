package settings

import (
	"context"
	"errors"
	"fmt"
)

// ErrNotAsExpected is UpdateIf's refusal: the setting shows another value than the caller's.
var ErrNotAsExpected = errors.New("the setting changed since")

// UpdateIf sets key to value only while it shows want (its effective value, defaults included),
// in one step under the store's lock: a change by another client since the caller looked is then
// refused with ErrNotAsExpected, not overwritten. An undo's way back puts a setting back so.
func (s *Store) UpdateIf(_ context.Context, key, want, value string) (*Snapshot, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if now := s.Snapshot().Values[key]; now != want {
		return nil, fmt.Errorf("%w: %s is %q, not %q", ErrNotAsExpected, key, now, want)
	}
	return s.updateLocked(map[string]string{key: value})
}
