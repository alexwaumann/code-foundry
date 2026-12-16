package pageop

import (
	"errors"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// The actions on a pull request. The command of the same name does each of them.

func init() {
	for _, p := range []plugin.Provider{
		plugin.ByCommand(pageapi.PRRefresh, normalizeTarget, nil),
		plugin.ByCommand(pageapi.PRReady, normalizeTarget, nil),
		plugin.ByCommand(pageapi.PRDraft, normalizeTarget, nil),
		plugin.ByCommand(pageapi.PRClose, normalizeTarget, nil),
		plugin.ByCommand(pageapi.PRReopen, normalizeTarget, nil),
		plugin.ByCommand(pageapi.PRRevert, normalizeTarget, nil),
		plugin.ByCommand(pageapi.PRMerge, prMerge, nil),
		plugin.ByCommand(pageapi.PRAutoMerge, prAutoMerge, nil),
		plugin.ByCommand(pageapi.PRReview, prReview, nil),
		plugin.ByCommand(pageapi.PRReviewRequest, prReviewRequest, nil),
		plugin.ByCommand(pageapi.PRComment, prComment, nil),
		plugin.ByCommand(pageapi.PRCheckbox, prCheckbox, nil),
	} {
		provide(func(Deps) plugin.Provider { return p })
	}
}

// prMerge: a page merges the commit it has shown, and the command merges whatever is there if
// it is told none.
func prMerge(a *pageapi.PRMergeArgs) error {
	if !gh.IsCommitSHA(a.HeadSHA) {
		return errors.New("pr.merge needs the full headSha shown in the review")
	}
	return normalizeTarget(&a.PullRequestTarget)
}

func prAutoMerge(a *pageapi.PRAutoMergeArgs) error {
	switch given := a.Method != "" || a.HeadSHA != ""; {
	case a.Off && given:
		return errors.New("omit method and headSha when turning off auto-merge")
	case !a.Off && (a.Method == "" || !gh.IsCommitSHA(a.HeadSHA)):
		return errors.New("pr.auto-merge needs a method and the full headSha shown in the review")
	}
	return normalizeTarget(&a.PullRequestTarget)
}

func prReview(a *pageapi.PRReviewArgs) error {
	if a.HeadSHA != "" && !gh.IsCommitSHA(a.HeadSHA) {
		return errors.New("pr.review needs the full headSha shown in the review")
	}
	if a.Verdict != "approve" || strings.TrimSpace(a.Body) != "" {
		body, err := gh.NormalizeComment(a.Body)
		if err != nil {
			return err
		}
		a.Body = body
	}
	return normalizeTarget(&a.PullRequestTarget)
}

func prReviewRequest(a *pageapi.PRReviewRequestArgs) error {
	return normalizeTarget(&a.PullRequestTarget)
}

func prComment(a *pageapi.PRCommentArgs) (err error) {
	if a.Body, err = gh.NormalizeComment(a.Body); err != nil {
		return err
	}
	return normalizeTarget(&a.PullRequestTarget)
}

func prCheckbox(a *pageapi.PRCheckboxArgs) error { return normalizeTarget(&a.PullRequestTarget) }
