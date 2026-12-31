package command

import "context"

// The ShowView names of the palette's picks of a pull request to merge, to review, to comment
// on, to ask a review for or to link to a thread: an action on per-window GUI state like
// ViewPullRequestGoto.
const (
	ViewPullRequestMergePick         = "pr.merge.pick"
	ViewPullRequestReviewPick        = "pr.review.pick"
	ViewPullRequestCommentPick       = "pr.comment.pick"
	ViewPullRequestRequestReviewPick = "pr.request-review.pick"
	ViewThreadPRLinkPick             = "thread.pr.link.pick"
)

// prPickCommands are pr.merge.pick, pr.review.pick, pr.comment.pick, pr.request-review.pick and
// thread.pr.link.pick, the window's own: Go to Pull Request as a pick, in the groups of what it
// is for, whose row opens the app's merge, review, comment or Request a Review dialog for that
// pull request, or the thread pick that links it (docs/PLUGIN-VIEWS.md, "Picking a pull request
// in the palette"). They are offered always, beside the command's own row for the pull request in
// front, so that the user finds that another can be picked. Not page operations: a caller names
// its pull request, with ask. The CLI's reach every window through ShowView.
func (d ViewDeps) prPickCommands() []Command {
	cmd := func(name, title, desc string) Command {
		return Command{
			Name:        name,
			Internal:    ForWindow,
			JSON:        emitJSON,
			Title:       title,
			Description: desc,
			Category:    "Pull Request",
			NoIndex:     true,
			Run: func(_ context.Context, uctx Context, _ Args) (Result, error) {
				return EmitTo(d.Emitter, showViewIntent(name, nil)).CLIResult(uctx), nil
			},
		}
	}
	return []Command{
		cmd(ViewPullRequestMergePick, "Merge Pull Request…",
			"Pick a pull request to merge, this thread's and those ready to merge first, and open the merge dialog for it."),
		cmd(ViewPullRequestReviewPick, "Review Pull Request…",
			"Pick a pull request to review, those that wait for your review and this thread's first, and open the review dialog for it."),
		cmd(ViewPullRequestCommentPick, "Comment on Pull Request…",
			"Pick a pull request to comment on, this thread's and the open ones first, and open the comment dialog for it."),
		cmd(ViewPullRequestRequestReviewPick, "Request a Review…",
			"Pick an open pull request, this thread's first, and open the Request a Review dialog for it."),
		cmd(ViewThreadPRLinkPick, "Link Pull Request to Thread…",
			"Pick a pull request, then the thread to link it to, the threads of the space on screen first."),
	}
}
