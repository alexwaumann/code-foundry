package command

import (
	"context"
	"fmt"
	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"reflect"

	"github.com/alexwaumann/code-foundry/internal/publicrecord"
)

// LinkThreadPullRequestParams is what Thread.LinkPullRequest takes.
type LinkThreadPullRequestParams struct {
	ID string
	// A GitHub pull request URL (https://github.com/owner/name/pull/123, anything after
	// the number ignored) or "owner/name#123".
	PullRequest string
	// Link it as a review (LINKED_PULL_REQUEST_ROLE_REVIEW) of ReviewHeadSHA, the pull
	// request's head commit at the hand-off: the link is made when missing, then marked,
	// given that head (empty keeps the recorded one) and the time, and the thread is
	// republished on every such call. pr.task review-request sends it.
	Review        bool
	ReviewHeadSHA string
}

// LinkThreadPullRequestResult is what Thread.LinkPullRequest gives.
type LinkThreadPullRequestResult struct {
	Thread *v1.Thread
	// The link is new; false when the thread already had it.
	Linked bool
	// The link as the thread has it (the existing one when linked is false).
	Link *v1.LinkedPullRequest
}

// PullRequestLinkBackend backs thread.pr.link.
type PullRequestLinkBackend interface {
	LinkPullRequest(context.Context, LinkThreadPullRequestParams) (*LinkThreadPullRequestResult, error)
}

// threadPRLink is thread.pr.link: a pull request linked to a thread by hand, like the
// ones Claude and the daemon link. There is no unlink.
func threadPRLink(b ThreadBackend, idArg ArgSpec) Command {
	return Command{
		Name:        "thread.pr.link",
		JSON:        reflect.TypeFor[PullRequestLinked](),
		NoPalette:   true,
		Title:       "Link Pull Request to Thread",
		Description: "Link a GitHub pull request to a thread by hand, like Claude's links (never removed).",
		Category:    "Thread",
		Args: []ArgSpec{
			idArg,
			{Name: "pr", Type: String, Required: true, Positional: true, Description: "The pull request: its GitHub URL or owner/name#123"},
		},
		When: hasThread,
		Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
			res, err := b.LinkPullRequest(ctx, LinkThreadPullRequestParams{ID: a.String("id"), PullRequest: a.String("pr")})
			if err != nil {
				return Result{}, err
			}
			l, s := res.Link, res.Thread
			msg := fmt.Sprintf("linked %s#%d to thread %s", l.GetSlug(), l.GetNumber(), threadLabel(s))
			if !res.Linked {
				msg = fmt.Sprintf("thread %s already has %s#%d linked", threadLabel(s), l.GetSlug(), l.GetNumber())
			}
			return Result{Message: msg, JSON: PullRequestLinked{Thread: publicrecord.Thread(s), Linked: res.Linked, PullRequest: publicrecord.LinkedPullRequest(l)}}, nil
		},
	}
}
