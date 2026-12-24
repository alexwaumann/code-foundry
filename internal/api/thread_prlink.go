package api

import (
	"context"
	"strconv"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

// LinkPullRequest links a pull request to a thread by hand. The store republishes the thread
// when the link is new. With review it links the pull request as a review of review_head_sha
// instead (prlink_review.go), republished always. With off it takes the link off and keeps it
// off (prlink_off.go).
func (h *Thread) LinkPullRequest(ctx context.Context, p command.LinkThreadPullRequestParams) (*command.LinkThreadPullRequestResult, error) {
	if p.Off {
		s, had, err := h.store.UnlinkPullRequest(ctx, p.ID, p.PullRequest)
		if err != nil {
			return nil, threadError(err)
		}
		slug, number, _ := thread.ParsePullRequestLink(p.PullRequest) // UnlinkPullRequest read it
		return &command.LinkThreadPullRequestResult{Thread: threadToProto(s), Removed: had,
			Link: &v1.LinkedPullRequest{Slug: slug, Number: int32(number), Url: "https://github.com/" + slug + "/pull/" + strconv.Itoa(number)}}, nil
	}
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
