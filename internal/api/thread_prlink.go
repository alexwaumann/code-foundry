package api

import (
	"context"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

// LinkPullRequest links a pull request to a thread by hand (docs/notes/pr-daemon-actions.md).
// The store republishes the thread when the link is new. With review it links the pull
// request as a review of review_head_sha instead (prlink_review.go), republished always.
func (h *Thread) LinkPullRequest(ctx context.Context, req *connect.Request[v1.LinkThreadPullRequestRequest]) (*connect.Response[v1.LinkThreadPullRequestResponse], error) {
	link := h.store.LinkPullRequest
	if req.Msg.GetReview() {
		link = func(ctx context.Context, id, ref string) (thread.Thread, thread.LinkedPullRequest, bool, error) {
			return h.store.LinkReviewPullRequest(ctx, id, ref, req.Msg.GetReviewHeadSha())
		}
	}
	s, l, linked, err := link(ctx, req.Msg.GetId(), req.Msg.GetPullRequest())
	if err != nil {
		return nil, threadError(err)
	}
	return connect.NewResponse(&v1.LinkThreadPullRequestResponse{Thread: threadToProto(s), Linked: linked, Link: linkedPullRequestToProto(l)}), nil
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
