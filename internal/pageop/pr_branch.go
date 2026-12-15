package pageop

import (
	"context"
	"errors"
	"strings"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.WatchedMessage(pageapi.PRBranch, prBranch{d}) })
}

// prBranch is the user's pull requests for one branch, from the GitHub store's cache. A read
// never waits for GitHub: it asks for the branch to be polled, and the poll is a change.
type prBranch struct{ Deps }

func (prBranch) Normalize(a *pageapi.PRBranchArgs) error {
	slug, err := gh.NormalizeSlug(a.Repo)
	if err != nil {
		return errors.New("repo must be owner/name")
	}
	// The store trims the name and publishes it trimmed.
	a.Repo, a.Branch = slug, strings.TrimSpace(a.Branch)
	if a.Branch == "" || len(a.Branch) > 255 || strings.ContainsAny(a.Branch, "\x00\r\n") {
		return errors.New("expected a branch name")
	}
	return nil
}

func (p prBranch) Read(ctx context.Context, a pageapi.PRBranchArgs) (*v1.GetBranchPullRequestsResponse, error) {
	return GitHub(p.Gh.GetBranchPullRequests(ctx, connect.NewRequest(&v1.GetBranchPullRequestsRequest{RepoSlug: a.Repo, HeadRef: a.Branch})))
}

func (p prBranch) Changes(a pageapi.PRBranchArgs) []plugin.Change {
	return []plugin.Change{
		plugin.On(p.Bus, func(e gh.BranchPullRequestsUpdated) bool { return e.Slug == a.Repo && e.HeadRef == a.Branch }),
		plugin.On[gh.ViewerUpdated](p.Bus, nil),
		// The store stops polling a branch nobody has read for a while.
		plugin.Every(gh.DefaultHotLease / 2),
	}
}
