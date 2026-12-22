package ghtest

import (
	"context"
	"fmt"
	"slices"

	"github.com/alexwaumann/code-foundry/internal/store/gh"
)

var _ gh.Stacked = (*Store)(nil)

// SetStacked sets the open pull requests based on branch in slug. Moving stuck, when it is not
// 0, fails.
func (s *Store) SetStacked(slug, branch string, stuck int, numbers ...int) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.stacked == nil {
		s.stacked = map[string][]int{}
	}
	s.stacked[slug+" "+branch], s.stuck = slices.Clone(numbers), stuck
}

// StackedPullRequests implements gh.Stacked. SetError fails it.
func (s *Store) StackedPullRequests(_ context.Context, slug, branch string) ([]int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.err != nil {
		return nil, s.err
	}
	return slices.Clone(s.stacked[slug+" "+branch]), nil
}

// MoveStackedPullRequests implements gh.Stacked: it records "move stacked <slug> <branch> to
// <to>" and moves those that were set, up to the one that is stuck. SetError fails it.
func (s *Store) MoveStackedPullRequests(_ context.Context, slug, branch, to string) (moved, left []int, err error) {
	s.record("move stacked %s %s to %s", slug, branch, to)
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.err != nil {
		return nil, nil, s.err
	}
	key := slug + " " + branch
	numbers := s.stacked[key]
	if i := slices.Index(numbers, s.stuck); i >= 0 {
		s.stacked[key] = numbers[i:]
		return numbers[:i], numbers[i:], fmt.Errorf("#%d is based on it and could not be moved to %s", s.stuck, to)
	}
	delete(s.stacked, key)
	return numbers, nil, nil
}
