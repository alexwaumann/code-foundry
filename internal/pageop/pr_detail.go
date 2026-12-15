package pageop

import (
	"context"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.WatchedMessage(pageapi.PRDetail, prDetail{d}) })
}

// prDetail is one pull request with everything about it, from the GitHub store's cache.
type prDetail struct{ Deps }

func (prDetail) Normalize(a *pageapi.PullRequestTarget) error { return normalizeTarget(a) }

func (p prDetail) Read(ctx context.Context, a pageapi.PullRequestTarget) (*v1.GetPullRequestDetailResponse, error) {
	return p.pullRequest(ctx, a)
}

func (p prDetail) Changes(a pageapi.PullRequestTarget) []plugin.Change {
	return []plugin.Change{
		p.anotherViewer(),
		// One that found nothing new still ends the refresh that the value shows, and
		// moves its time.
		p.detailFetched(a, true),
		lease(),
	}
}
