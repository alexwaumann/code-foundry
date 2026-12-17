package pageop

import (
	"context"
	"errors"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.PRReviewers, prReviewers{d}) })
}

// prReviewers is who can be asked to review a pull request. A search goes to GitHub.
type prReviewers struct{ Deps }

func (prReviewers) Normalize(a *pageapi.PRReviewersArgs) error {
	if len(a.Query) > 256 {
		return errors.New("reviewer search is limited to 256 bytes")
	}
	return normalizeTarget(&a.PullRequestTarget)
}

func (p prReviewers) Read(ctx context.Context, a pageapi.PRReviewersArgs) (pageapi.ReviewerCandidates, error) {
	r, err := answer(p.Gh.ListReviewerCandidates(ctx, connect.NewRequest(&v1.ListReviewerCandidatesRequest{RepoSlug: a.Repo, Number: a.Number, Query: a.Query})))
	if err != nil {
		return pageapi.ReviewerCandidates{}, err
	}
	return reviewerCandidatesOf(r), nil
}

// Changes has no lease: the list is not polled, and reading it again for nothing is a search.
func (p prReviewers) Changes(a pageapi.PRReviewersArgs) []plugin.Change {
	return []plugin.Change{p.anotherViewer(), p.detailFetched(a.PullRequestTarget, false)}
}
