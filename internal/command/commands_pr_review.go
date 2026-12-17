package command

import (
	"context"
	"fmt"
	"reflect"

	"connectrpc.com/connect"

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

// reviewCommands are pr.review (GhService.SubmitPullRequestReview) and pr.comment
// (GhService.AddPullRequestComment). Neither asks for confirmation. The daemon trims and
// checks the body (INVALID_ARGUMENT), and who may review is GitHub's call: the daemon
// relays its refusal (FAILED_PRECONDITION with GitHub's message).
func reviewCommands(b GhBackend, slug, number ArgSpec) []Command {
	return []Command{
		{
			Name:        "pr.review",
			NoPalette:   true,
			Title:       "Review Pull Request",
			Description: "Submit a review on a pull request: approve, request changes, or comment (a body is required for the last two).",
			Category:    "Pull Request",
			JSON:        reflect.TypeFor[*pageapi.ReviewOutcome](),
			Args: []ArgSpec{slug, number,
				{Name: "verdict", Type: Enum, Enum: []string{"approve", "request-changes", "comment"}, Required: true,
					Description: "The review: approve, request-changes, or comment"},
				{Name: "body", Type: String, Positional: true, FileOrStdin: true,
					Description: "The review's text (Markdown); required for request-changes and comment" + FileInput},
				{Name: "head-sha", Type: String, Required: true, Description: "Review this commit (full SHA), the head you looked at: refused when the pull request has new commits since"},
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
				res, err := b.SubmitPullRequestReview(ctx, connect.NewRequest(&v1.SubmitPullRequestReviewRequest{
					RepoSlug: a.String("repo"), Number: int32(n), Event: v.event, Body: a.String("body"),
					ExpectedHeadSha: a.String("head-sha"),
				}))
				if err != nil {
					return Result{}, err
				}
				msg := fmt.Sprintf(v.done, n)
				if sha := res.Msg.GetCommitSha(); sha != "" {
					msg += " at " + shortHead(sha)
				}
				return Result{Message: msg, JSON: &pageapi.ReviewOutcome{CommitSHA: res.Msg.GetCommitSha()}}, nil
			},
		},
		{
			Name:        "pr.comment",
			NoPalette:   true,
			Title:       "Comment on Pull Request",
			Description: "Post a comment on a pull request's conversation (not a review).",
			Category:    "Pull Request",
			JSON:        NoJSON,
			Args: []ArgSpec{slug, number,
				{Name: "body", Type: String, Required: true, Positional: true, FileOrStdin: true, Description: "The comment's text (Markdown)" + FileInput},
			},
			Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
				if err := checkPullRequestArgs(a); err != nil {
					return Result{}, err
				}
				n := a.Int("number")
				_, err := b.AddPullRequestComment(ctx, connect.NewRequest(&v1.AddPullRequestCommentRequest{
					RepoSlug: a.String("repo"), Number: int32(n), Body: a.String("body"),
				}))
				if err != nil {
					return Result{}, err
				}
				return Result{Message: fmt.Sprintf("Commented on #%d", n)}, nil
			},
		},
	}
}
