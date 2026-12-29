package command

import (
	"context"
	"fmt"
	"reflect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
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
	// republished on every such call. pr.task review sends it.
	Review        bool
	ReviewHeadSHA string
	// Off takes the link off the thread instead, and keeps it off: what linked it (Claude, a
	// branch, a child) does not again, only a link by hand or a review. Not with Review.
	Off bool
}

// LinkThreadPullRequestResult is what Thread.LinkPullRequest gives.
type LinkThreadPullRequestResult struct {
	Thread *v1.Thread
	// The link is new; false when the thread already had it.
	Linked bool
	// The link as the thread has it (the existing one when linked is false); with off, the
	// pull request's.
	Link *v1.LinkedPullRequest
	// With off: the thread had the link.
	Removed bool
}

// PullRequestLinkBackend backs thread.pr.link.
type PullRequestLinkBackend interface {
	LinkPullRequest(context.Context, LinkThreadPullRequestParams) (*LinkThreadPullRequestResult, error)
}

// threadPRLink is thread.pr.link: a pull request linked to a thread by hand, like the
// ones Claude and the daemon link, or with --linked=false taken off it for good. A page
// names the thread that the user picked in it (thread, linked after their press), or has
// them pick one in the window's ThreadDialog (pick).
func threadPRLink(b ThreadBackend) Command {
	return Command{
		Name:        "thread.pr.link",
		JSON:        reflect.TypeFor[PullRequestLinked](),
		NoPalette:   true,
		Title:       "Link Pull Request to Thread",
		Description: "Link a pull request to a thread by hand. --linked=false takes it off for good: only a link by hand brings it back.",
		Category:    "Thread",
		Args: []ArgSpec{
			{Name: "repo", Type: String, Required: true, Positional: true, Description: `GitHub repository, "owner/name"`},
			{Name: "number", Type: Int, Required: true, Positional: true, Description: "Pull request number"},
			{Name: "thread", Type: String, Required: true, Context: ContextThread, ID: ThreadID, Description: "The thread (default: the one this runs in, or the selected one)" + IDHelp},
			{Name: "linked", Type: Bool, Default: "true", CLIOnly: true, Description: "false takes it off"},
			{Name: "pick", Type: Bool, Description: "The user picks the thread (a page or a PR tab only)"},
		},
		When: hasThread,
		Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
			if a.Bool("pick") {
				return Result{}, InvalidArg("pick", "the user picks the thread in the app, from a page or a pull request's tab: name it with --thread here")
			}
			slug, err := repoArg(a)
			if err != nil {
				return Result{}, err
			}
			n, err := prNumber(a)
			if err != nil {
				return Result{}, err
			}
			ref := fmt.Sprintf("%s#%d", slug, n)
			off := !a.Bool("linked")
			res, err := b.LinkPullRequest(ctx, LinkThreadPullRequestParams{ID: a.String("thread"), PullRequest: ref, Off: off})
			if err != nil {
				return Result{}, err
			}
			l, s := res.Link, res.Thread
			var msg string
			switch {
			case off && res.Removed:
				msg = fmt.Sprintf("took %s#%d off thread %s; it stays off", l.GetSlug(), l.GetNumber(), threadLabel(s))
			case off:
				msg = fmt.Sprintf("thread %s had no %s#%d linked; it stays off", threadLabel(s), l.GetSlug(), l.GetNumber())
			case res.Linked:
				msg = fmt.Sprintf("linked %s#%d to thread %s", l.GetSlug(), l.GetNumber(), threadLabel(s))
			default:
				msg = fmt.Sprintf("thread %s already has %s#%d linked", threadLabel(s), l.GetSlug(), l.GetNumber())
			}
			return Result{Message: msg, JSON: PullRequestLinked{
				Thread: publicrecord.Thread(s), Linked: res.Linked, Removed: res.Removed, PullRequest: publicrecord.LinkedPullRequest(l),
			}}, nil
		},
	}
}
