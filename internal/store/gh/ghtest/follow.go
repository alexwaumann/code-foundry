package ghtest

import (
	"context"

	"github.com/alexwaumann/code-foundry/internal/store/gh"
)

// PullRequestSummary answers what CachedPullRequest finds.
func (s *Store) PullRequestSummary(ctx context.Context, slug string, number int) (gh.PullRequest, error) {
	if p, ok := s.CachedPullRequest(slug, number); ok {
		return p, nil
	}
	d, err := s.PullRequest(ctx, slug, number)
	return d.PullRequest, err
}

// PullRequestChecks answers as PullRequest does.
func (s *Store) PullRequestChecks(ctx context.Context, slug string, number int) (gh.PullRequestDetail, error) {
	return s.PullRequest(ctx, slug, number)
}
