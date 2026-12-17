package pageop

import (
	"context"

	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.PRGet, prGet{d}) })
}

// prGet is one pull request as the lists have it, from the GitHub store's record of it. The
// store polls it for a while after each read, in the request that it makes for the lists.
type prGet struct{ Deps }

func (prGet) Normalize(a *pageapi.PullRequestTarget) error { return normalizeTarget(a) }

func (p prGet) Read(ctx context.Context, a pageapi.PullRequestTarget) (pageapi.PullRequest, error) {
	pr, err := p.PullRequests.PullRequestSummary(ctx, a.Repo, int(a.Number))
	if err != nil {
		return pageapi.PullRequest{}, &pageapi.Error{Code: failure(err), Err: err}
	}
	return pullRequestOf(pr), nil
}

func (p prGet) Changes(a pageapi.PullRequestTarget) []plugin.Change {
	return []plugin.Change{p.pullRequestMoved(a), p.anotherViewer(), lease()}
}
