package api

import (
	"context"
	"errors"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
)

// GhService's review writes: SubmitPullRequestReview and AddPullRequestComment. Thin:
// the gh store validates the body, sends the mutation, and shows the change.

var reviewEvents = map[v1.PullRequestReviewEvent]gh.ReviewEvent{
	v1.PullRequestReviewEvent_PULL_REQUEST_REVIEW_EVENT_APPROVE:         gh.ReviewEventApprove,
	v1.PullRequestReviewEvent_PULL_REQUEST_REVIEW_EVENT_REQUEST_CHANGES: gh.ReviewEventRequestChanges,
	v1.PullRequestReviewEvent_PULL_REQUEST_REVIEW_EVENT_COMMENT:         gh.ReviewEventComment,
}

// SubmitPullRequestReview submits a review as the viewer.
func (h *Gh) SubmitPullRequestReview(ctx context.Context, p command.SubmitPullRequestReviewParams) (*command.SubmitPullRequestReviewResult, error) {
	event, ok := reviewEvents[p.Event]
	if !ok {
		return nil, connect.NewError(connect.CodeInvalidArgument, errors.New("event is required: approve, request changes, or comment"))
	}
	r, err := h.store.SubmitPullRequestReview(ctx, p.RepoSlug, p.Number,
		gh.ReviewSubmission{Event: event, Body: p.Body, ExpectedHeadSHA: p.ExpectedHeadSHA})
	if err != nil {
		return nil, ghError(err)
	}
	return &command.SubmitPullRequestReviewResult{
		ID: r.ID, URL: r.URL, State: reviewStateOf(r.State), Author: r.Author, SubmittedAt: r.SubmittedAt,
		CommitSHA: r.CommitSHA,
	}, nil
}

// AddPullRequestComment posts a comment on a pull request's conversation.
func (h *Gh) AddPullRequestComment(ctx context.Context, repoSlug string, number int, body string) (*command.AddPullRequestCommentResult, error) {
	c, err := h.store.AddPullRequestComment(ctx, repoSlug, number, body)
	if err != nil {
		return nil, ghError(err)
	}
	return &command.AddPullRequestCommentResult{ID: c.ID, URL: c.URL, CreatedAt: c.CreatedAt}, nil
}
