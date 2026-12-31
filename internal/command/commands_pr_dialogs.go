package command

import (
	"context"
	"fmt"
	"strconv"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/store/gh"
)

// ViewPullRequestMerge, ViewPullRequestReview and ViewPullRequestComment are the ShowViews of
// pr.merge, pr.review and pr.comment with ask: the app's merge, review and comment dialogs, the
// ones the palette's Merge #142, Review #142 and Comment on #142 open, for the pull request that
// the call names.
const (
	ViewPullRequestMerge   = "pr.merge"
	ViewPullRequestReview  = "pr.review"
	ViewPullRequestComment = "pr.comment"
	// ViewPullRequestRequestReview is pr.request-review's with ask: the Request a Review dialog.
	ViewPullRequestRequestReview = "pr.request-review"
)

// prMergeDialog is pr.merge's dialog in the app (Command.Dialog): the method and the branch's
// deletion are asked there, and what the call gives of them is filled in. It ends with the
// window's run of pr.merge, whose MergeOutcome is the answer, also for Merge when ready.
var prMergeDialog = &AppDialog{
	View: ViewPullRequestMerge, Name: "the merge dialog", Shows: "pr.get",
	Params: prDialogParams("head", "method", "delete-branch"),
}

// prReviewDialog is pr.review's dialog in the app (Command.Dialog): the verdict and the text are
// asked there, and what the call gives of them is filled in. It ends with the window's run of
// pr.review, whose ReviewOutcome is the answer.
var prReviewDialog = &AppDialog{
	View: ViewPullRequestReview, Name: "the review dialog", Shows: "pr.get",
	Params: prDialogParams("head", "verdict", "body"),
}

// prCommentDialog is pr.comment's dialog in the app (Command.Dialog): the text is asked there,
// and what the call gives of it is filled in. It ends with the window's run of pr.comment, whose
// answer is the call's.
var prCommentDialog = &AppDialog{
	View: ViewPullRequestComment, Name: "the comment dialog", Shows: "pr.get",
	Params: prDialogParams("body"),
}

// prRequestReviewDialog is pr.request-review's dialog in the app (Command.Dialog): the user picks
// who to ask there, several at once, and the dialog asks each with a run of pr.request-review. Its
// answer is who it asked (dialog.answered --value: their logins, comma-separated), which a call's
// login is picked in already.
var prRequestReviewDialog = &AppDialog{
	View: ViewPullRequestRequestReview, Name: "the Request a Review dialog", Shows: "pr.get",
	Params: func(ctx context.Context, uctx Context, a Args) (map[string]string, error) {
		if a.Given("requested") && !a.Bool("requested") {
			return nil, InvalidArg("requested", "the Request a Review dialog requests reviews: withdraw one without ask")
		}
		return prDialogParams("login", "kind")(ctx, uctx, a)
	},
	Resolve: reviewsRequested,
}

// reviewsRequested is the answer of the Request a Review dialog: whom the user asked there.
func reviewsRequested(_ context.Context, params map[string]string, value string) (Result, error) {
	var logins []string
	for l := range strings.SplitSeq(value, ",") {
		if l = strings.TrimSpace(l); l != "" {
			logins = append(logins, l)
		}
	}
	if len(logins) == 0 {
		return Result{}, InvalidArg("value", "the Request a Review dialog answers with the logins it asked, comma-separated")
	}
	return Result{Message: fmt.Sprintf("the user requested reviews from %s on #%s in the Request a Review dialog", andList(logins), params["number"])}, nil
}

// prDialogParams is what a call of pr.merge, pr.review or pr.comment with ask gives its dialog:
// the pull request, which it needs, and the fields of its own that the call fills in. Of them
// "head" is the head the caller was shown, which the dialog holds the action to and says at once
// when it is no longer the head; without one the dialog holds the action to the one it shows.
func prDialogParams(fields ...string) func(context.Context, Context, Args) (map[string]string, error) {
	return func(_ context.Context, _ Context, a Args) (map[string]string, error) {
		if err := checkPullRequestArgs(a); err != nil {
			return nil, err
		}
		if sha := a.String("head"); sha != "" && !gh.IsCommitSHA(sha) {
			return nil, InvalidArg("head", "head must be a full commit SHA")
		}
		params := map[string]string{"repo": a.String("repo"), "number": strconv.Itoa(a.Int("number"))}
		for _, name := range fields {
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
