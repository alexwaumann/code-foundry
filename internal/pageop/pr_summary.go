package pageop

import (
	"context"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.WatchedMessage(pageapi.PRSummary, prSummary{d}) })
}

// prSummary is one pull request as the lists have it, from the GitHub store's record of it. The
// store polls it for a while after each read, in the request that it makes for the lists.
type prSummary struct{ Deps }

func (prSummary) Normalize(a *pageapi.PullRequestTarget) error { return normalizeTarget(a) }

func (p prSummary) Read(ctx context.Context, a pageapi.PullRequestTarget) (*v1.PullRequest, error) {
	pr, err := p.PullRequests.PullRequestSummary(ctx, a.Repo, int(a.Number))
	if err != nil {
		return nil, &pageapi.Error{Code: failure(err), Err: err}
	}
	return pr, nil
}

func (p prSummary) Changes(a pageapi.PullRequestTarget) []plugin.Change {
	return []plugin.Change{p.pullRequestMoved(a), p.anotherViewer(), lease()}
}
