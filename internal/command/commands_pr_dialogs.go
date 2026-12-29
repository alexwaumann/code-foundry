package command

import (
	"context"
	"strconv"

	"github.com/alexwaumann/code-foundry/internal/store/gh"
)

// ViewPullRequestMerge and ViewPullRequestReview are the ShowViews of pr.merge and pr.review with
// ask: the app's merge and review dialogs, the ones the palette's Merge #142 and Review #142
// open, for the pull request that the call names.
const (
	ViewPullRequestMerge  = "pr.merge"
	ViewPullRequestReview = "pr.review"
)

// prMergeDialog is pr.merge's dialog in the app (Command.Dialog): the method and the branch's
// deletion are asked there, and what the call gives of them is filled in. It ends with the
// window's run of pr.merge, whose MergeOutcome is the answer, also for Merge when ready.
var prMergeDialog = &AppDialog{
	View: ViewPullRequestMerge, Name: "the merge dialog", Shows: "pr.get",
	Params: prDialogParams("method", "delete-branch"),
}

// prReviewDialog is pr.review's dialog in the app (Command.Dialog): the verdict and the text are
// asked there, and what the call gives of them is filled in. It ends with the window's run of
// pr.review, whose ReviewOutcome is the answer.
var prReviewDialog = &AppDialog{
	View: ViewPullRequestReview, Name: "the review dialog", Shows: "pr.get",
	Params: prDialogParams("verdict", "body"),
}

// prDialogParams is what a call of pr.merge or pr.review with ask gives its dialog: the pull
// request, which it needs; the head the caller was shown, which the dialog holds the action to
// and says at once when it is no longer the head; and the fields of its own that the call fills
// in. Without a head the dialog holds the action to the one it shows.
func prDialogParams(fields ...string) func(context.Context, Context, Args) (map[string]string, error) {
	return func(_ context.Context, _ Context, a Args) (map[string]string, error) {
		if err := checkPullRequestArgs(a); err != nil {
			return nil, err
		}
		if sha := a.String("head"); sha != "" && !gh.IsCommitSHA(sha) {
			return nil, InvalidArg("head", "head must be a full commit SHA")
		}
		params := map[string]string{"repo": a.String("repo"), "number": strconv.Itoa(a.Int("number"))}
		for _, name := range append([]string{"head"}, fields...) {
			switch {
			case !a.Given(name):
			case name == "delete-branch":
				params[name] = strconv.FormatBool(a.Bool(name))
			default:
				params[name] = a.String(name)
			}
		}
		return params, nil
	}
}
