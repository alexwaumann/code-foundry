package api

import (
	"context"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

// LinkPullRequest links a pull request to a thread by hand. The store republishes the thread
// when the link is new. With review it links the pull request as a review of review_head_sha
// instead (prlink_review.go), republished always.
func (h *Thread) LinkPullRequest(ctx context.Context, p command.LinkThreadPullRequestParams) (*command.LinkThreadPullRequestResult, error) {
	link := h.store.LinkPullRequest
	if p.Review {
		link = func(ctx context.Context, id, ref string) (thread.Thread, thread.LinkedPullRequest, bool, error) {
			return h.store.LinkReviewPullRequest(ctx, id, ref, p.ReviewHeadSHA)
		}
	}
	s, l, linked, err := link(ctx, p.ID, p.PullRequest)
	if err != nil {
		return nil, threadError(err)
	}
	return &command.LinkThreadPullRequestResult{Thread: threadToProto(s), Linked: linked, Link: linkedPullRequestToProto(l)}, nil
}

func linkedPullRequestToProto(l thread.LinkedPullRequest) *v1.LinkedPullRequest {
	lp := &v1.LinkedPullRequest{Slug: l.Slug, Number: int32(l.Number), Url: l.URL}
	lp.LinkedAt = timestamp(l.LinkedAt)
	if l.Role == thread.LinkReview {
		lp.Role = v1.LinkedPullRequestRole_LINKED_PULL_REQUEST_ROLE_REVIEW
		lp.ReviewHeadSha = l.ReviewHeadSHA
		lp.ReviewedAt = timestamp(l.ReviewedAt)
	}
	return lp
}
