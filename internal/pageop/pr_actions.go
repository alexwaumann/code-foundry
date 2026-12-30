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
		plugin.ByCommand(pageapi.PRDraft, func(a *pageapi.PRDraftArgs) error { return normalizeTarget(&a.PullRequestTarget) }, nil),
		plugin.ByCommand(pageapi.PRClose, func(a *pageapi.PRCloseArgs) error { return normalizeTarget(&a.PullRequestTarget) }, nil),
		plugin.ByCommand(pageapi.PRRevert, normalizeTarget, nil),
		plugin.ByCommand(pageapi.PRMerge, prMerge, nil),
		plugin.ByCommand(pageapi.PRAutoMerge, prAutoMerge, nil),
		plugin.ByCommand(pageapi.PRReview, prReview, nil),
		plugin.ByCommand(pageapi.PRRequestReview, prRequestReview, nil),
		plugin.ByCommand(pageapi.PRComment, prComment, nil),
		plugin.ByCommand(pageapi.PRCheckbox, prCheckbox, nil),
	} {
		provide(func(Deps) plugin.Provider { return p })
	}
}

// prMerge: a page merges, and reviews, the commit that it has shown.
func prMerge(a *pageapi.PRMergeArgs) error {
	if !gh.IsCommitSHA(a.HeadSHA) {
		return errors.New("pr.merge needs the full head shown in the review")
	}
	return normalizeTarget(&a.PullRequestTarget)
}

func prAutoMerge(a *pageapi.PRAutoMergeArgs) error {
	switch off, given := a.On != nil && !*a.On, a.Method != "" || a.HeadSHA != ""; {
	case off && given:
		return errors.New("omit method and head when turning off auto-merge")
	case !off && (a.Method == "" || !gh.IsCommitSHA(a.HeadSHA)):
		return errors.New("pr.auto-merge needs a method and the full head shown in the review")
	}
	return normalizeTarget(&a.PullRequestTarget)
}

func prReview(a *pageapi.PRReviewArgs) error {
	if !gh.IsCommitSHA(a.HeadSHA) {
		return errors.New("pr.review needs the full head shown in the review")
	}
	// No verdict, which only ask leaves out: the app's review dialog asks for it, and for the text.
	asked := a.Verdict == "" && strings.TrimSpace(a.Body) == ""
	if !asked && (a.Verdict != "approve" || strings.TrimSpace(a.Body) != "") {
		body, err := gh.NormalizeComment(a.Body)
		if err != nil {
			return err
		}
		a.Body = body
	}
	return normalizeTarget(&a.PullRequestTarget)
}

func prRequestReview(a *pageapi.PRRequestReviewArgs) error {
	return normalizeTarget(&a.PullRequestTarget)
}

func prComment(a *pageapi.PRCommentArgs) (err error) {
	// No text, which only ask leaves out: the app's comment dialog asks for it.
	if a.Body != "" {
		if a.Body, err = gh.NormalizeComment(a.Body); err != nil {
			return err
		}
	}
	return normalizeTarget(&a.PullRequestTarget)
}

func prCheckbox(a *pageapi.PRCheckboxArgs) error { return normalizeTarget(&a.PullRequestTarget) }
