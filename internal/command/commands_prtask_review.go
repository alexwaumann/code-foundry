package command

import (
	"context"
	"fmt"
	"log/slog"
	"strconv"
	"strings"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
)

// pr.task review-request's hand-off: the thread the review goes to (the new thread, the
// --thread one, or the owner it is forwarded to) gets the pull request linked as a review
// of its head commit (ThreadService.LinkPullRequest with review; the store's
// prlink_review.go). A thread that already reviewed an earlier head gets a re-review
// scoped to the change since (PRTaskOptions.ReviewedSince); the agent checks the ancestry
// itself, the daemon runs no git and no compare.

// reviewedSince is the head th last reviewed the pull request (number, any of slugs) at,
// when task is a review and that head is known and differs from the pull request's head
// now; "" otherwise (no review link, no recorded head, the same head, no head now, or
// either not a commit id: the prompt then is the full review).
func reviewedSince(task prTask, th *v1.Thread, slugs []string, n int, detail *v1.PullRequestDetail) string {
	head := strings.TrimSpace(detail.GetPullRequest().GetHeadSha())
	if !task.review || !commitSHA.MatchString(head) {
		return ""
	}
	for _, l := range th.GetLinkedPullRequests() {
		if int(l.GetNumber()) != n || l.GetRole() != v1.LinkedPullRequestRole_LINKED_PULL_REQUEST_ROLE_REVIEW || !slugIn(l.GetSlug(), slugs) {
			continue
		}
		if old := strings.TrimSpace(l.GetReviewHeadSha()); commitSHA.MatchString(old) && !strings.EqualFold(old, head) {
			return old
		}
		return ""
	}
	return ""
}

// slugIn reports whether slug is one of slugs, case aside.
func slugIn(slug string, slugs []string) bool {
	for _, s := range slugs {
		if strings.EqualFold(strings.TrimSpace(s), slug) {
			return true
		}
	}
	return false
}

// markReview links the pull request to th as a review of its head after the task reached
// th, for a review task (res as it was for any other), and records the outcome in res: the
// head in its JSON, or why the link failed in its JSON and as one more line of its
// message. A failed link never fails the command: the task went out. since is the head
// the prompt was scoped from ("" for a full review).
func (d PullRequestThreadDeps) markReview(ctx context.Context, res Result, task prTask, th *v1.Thread, detail *v1.PullRequestDetail, since string) Result {
	if !task.review {
		return res
	}
	pr := detail.GetPullRequest()
	ref := pr.GetRepoSlug() + "#" + strconv.Itoa(int(pr.GetNumber()))
	head := pr.GetHeadSha()
	out, _ := res.JSON.(PRTaskResult)
	out.ReviewedSince = since
	_, err := d.Thread.LinkPullRequest(ctx, connect.NewRequest(&v1.LinkThreadPullRequestRequest{
		Id: th.GetId(), PullRequest: ref, Review: true, ReviewHeadSha: head,
	}))
	if err != nil {
		slog.Warn("pr.task: link the pull request to the thread as a review", "thread", th.GetId(), "pr", ref, "err", err)
		out.ReviewLinkError = errMessage(err)
		res.Message += fmt.Sprintf("\ncould not link %s to thread %s as a review: %s", ref, threadLabel(th), out.ReviewLinkError)
	} else {
		out.ReviewHeadSHA = head
	}
	res.JSON = out
	return res
}
