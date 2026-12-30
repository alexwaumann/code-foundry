package command

import (
	"context"
	"fmt"
	"reflect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// reviewVerdicts maps pr.review's verdict arg to GhService's event, and says what
// happened ("Approved #N").
var reviewVerdicts = map[string]struct {
	event v1.PullRequestReviewEvent
	done  string
}{
	"approve":         {v1.PullRequestReviewEvent_PULL_REQUEST_REVIEW_EVENT_APPROVE, "Approved #%d"},
	"request-changes": {v1.PullRequestReviewEvent_PULL_REQUEST_REVIEW_EVENT_REQUEST_CHANGES, "Requested changes on #%d"},
	"comment":         {v1.PullRequestReviewEvent_PULL_REQUEST_REVIEW_EVENT_COMMENT, "Commented on #%d (review)"},
}

// reviewCommands are pr.review and pr.comment. Neither asks for confirmation; with ask, each has the
// app's dialog ask the user for its text (and the review's verdict). The daemon trims and
// checks the body (INVALID_ARGUMENT), and who may review is GitHub's call: the daemon
// relays its refusal (FAILED_PRECONDITION with GitHub's message).
func reviewCommands(b GhBackend, slug, number ArgSpec) []Command {
	return []Command{
		{
			Name: "pr.review",
			// Approves a pull request, or asks for changes, in the user's name.
			AnswersForUser: true,
			// The palette's row reviews the pull request in front of the user ("Review #142
			// “title”"): the window opens its review dialog for it, which runs this as the one
			// question. With none in front, the row is not offered.
			DynamicTitle: inFrontTitle(b, "Review"),
			CallWhen:     pullRequestInFront,
			Title:        "Review Pull Request",
			Description:  "Submit a review on a pull request: approve, request changes, or comment (a body is required for the last two).",
			Category:     "Pull Request",
			JSON:         reflect.TypeFor[*pageapi.ReviewOutcome](),
			// With ask, the review dialog asks the user (prReviewDialog).
			Dialog: prReviewDialog,
			Args: []ArgSpec{slug, number,
				{Name: "verdict", Type: Enum, Enum: []string{"approve", "request-changes", "comment"}, Required: true,
					Description: "The review: approve, request-changes, or comment"},
				{Name: "body", Type: String, Positional: true, FileOrStdin: true,
					Description: "The review's text (Markdown); required for request-changes and comment" + FileInput},
				{Name: "head", Type: String, Required: true, Description: "Review this commit (full SHA), the head you looked at: refused when the pull request has new commits since"},
			},
			Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
				if err := checkPullRequestArgs(a); err != nil {
					return Result{}, err
				}
				// The Enum arg admits only the map's keys; the daemon checks the body.
				v := reviewVerdicts[a.String("verdict")]
				n := a.Int("number")
				if err := checkHeadSHA(uctx, a); err != nil {
					return Result{}, err
				}
				res, err := b.SubmitPullRequestReview(ctx, SubmitPullRequestReviewParams{
					RepoSlug: a.String("repo"), Number: n, Event: v.event, Body: a.String("body"),
					ExpectedHeadSHA: a.String("head"),
				})
				if err != nil {
					return Result{}, err
				}
				msg := fmt.Sprintf(v.done, n)
				if sha := res.CommitSHA; sha != "" {
					msg += " at " + shortHead(sha)
				}
				return Result{Message: msg, JSON: &pageapi.ReviewOutcome{CommitSHA: res.CommitSHA}}, nil
			},
		},
		{
			Name: "pr.comment",
			// The palette's row comments on the pull request in front of the user ("Comment on #142
			// “title”"): the window opens its comment dialog for it, which runs this. With none in
			// front, the row is not offered.
			DynamicTitle: inFrontTitle(b, "Comment on"),
			CallWhen:     pullRequestInFront,
			Title:        "Comment on Pull Request",
			Description:  "Post a comment on a pull request's conversation (not a review).",
			Category:     "Pull Request",
			JSON:         NoJSON,
			// With ask, the comment dialog asks the user for the text (prCommentDialog).
			Dialog: prCommentDialog,
			Args: []ArgSpec{slug, number,
				{Name: "body", Type: String, Required: true, Positional: true, FileOrStdin: true, Description: "The comment's text (Markdown); with ask, what the comment dialog starts with" + FileInput},
			},
			Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
				if err := checkPullRequestArgs(a); err != nil {
					return Result{}, err
				}
				n := a.Int("number")
				_, err := b.AddPullRequestComment(ctx, a.String("repo"), n, a.String("body"))
				if err != nil {
					return Result{}, err
				}
				return Result{Message: fmt.Sprintf("Commented on #%d", n)}, nil
			},
		},
	}
}
