package api

import (
	"context"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
)

// SetPullRequestClosed closes or reopens a pull request. Thin: the gh store checks the
// state and the viewer's permission, sends the mutation, and shows the change.
func (h *Gh) SetPullRequestClosed(ctx context.Context, repoSlug string, number int, closed bool) (*command.SetPullRequestClosedResult, error) {
	r, err := h.store.SetPullRequestClosed(ctx, repoSlug, number, closed)
	if err != nil {
		return nil, ghError(err)
	}
	return &command.SetPullRequestClosedResult{
		State:   enumOf[v1.PullRequestState](v1.PullRequestState_value, "PULL_REQUEST_STATE_", string(r.State)),
		Message: r.Message,
	}, nil
}
