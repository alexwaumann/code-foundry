package pageop

import (
	"context"

	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.PRDetail, prDetail{d}) })
}

// prDetail is one pull request with everything about it, from the GitHub store's cache.
type prDetail struct{ Deps }

func (prDetail) Normalize(a *pageapi.PullRequestTarget) error { return normalizeTarget(a) }

func (p prDetail) Read(ctx context.Context, a pageapi.PullRequestTarget) (pageapi.PullRequestDetail, error) {
	d, now, err := p.PullRequests.PullRequestDetail(ctx, a.Repo, int(a.Number))
	if err != nil {
		return pageapi.PullRequestDetail{}, &pageapi.Error{Code: failure(err), Err: err}
	}
	return detailOf(d, now), nil
}

func (p prDetail) Changes(a pageapi.PullRequestTarget) []plugin.Change {
	return []plugin.Change{
		p.anotherViewer(),
		// One that found nothing new still ends the refresh that the value shows, and
		// moves its time.
		p.detailFetched(a, true),
		// pullRequest is pr.get's, whoever reads that. The store tells of the two apart
		// for a detail that it no longer has in memory.
		p.pullRequestMoved(a),
		// As often as the app's own view of it reads (gui/frontend/src/stores/gh.ts). No poll
		// covers a pull request that is in no list, so only a read finds its copy too old. The
		// store decides: it asks GitHub at most once an interval, however many read.
		plugin.Every(gh.DefaultPollInterval),
	}
}
