package pageop

import (
	"context"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider {
		return plugin.OneShot(pageapi.ThreadPullRequestOwner, threadPullRequestOwner{d})
	})
}

// threadPullRequestOwner is the thread that a thread has a linked pull request from.
type threadPullRequestOwner struct{ Deps }

func (threadPullRequestOwner) Normalize(a *pageapi.PullRequestOwnerArgs) error {
	if err := needID(&a.ID); err != nil {
		return err
	}
	return normalizeTarget(&a.PullRequestTarget)
}

func (p threadPullRequestOwner) Read(ctx context.Context, a pageapi.PullRequestOwnerArgs) (pageapi.PullRequestOwner, error) {
	res, err := answer(p.Thread.PullRequestOwner(ctx, connect.NewRequest(&v1.PullRequestOwnerRequest{Id: a.ID, RepoSlugs: []string{a.Repo}, Number: a.Number})))
	return pageapi.PullRequestOwner{ThreadID: res.GetOwnerThreadId()}, err
}
