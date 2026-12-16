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

// What the operations on pull requests share.

func normalizeRepo(repo *string) error {
	slug, err := gh.NormalizeSlug(*repo)
	if err != nil {
		return errors.New("repo must be owner/name")
	}
	*repo = slug
	return nil
}

func normalizeTarget(t *pageapi.PullRequestTarget) error {
	if err := normalizeRepo(&t.Repo); err != nil {
		return err
	}
	if t.Number < 1 {
		return errors.New("number must be a positive integer")
	}
	return nil
}

func normalizeRevision(r *pageapi.PullRequestRevision) error {
	if err := normalizeTarget(&r.PullRequestTarget); err != nil {
		return err
	}
	if !gh.IsCommitSHA(r.HeadSHA) {
		return errors.New("expected the full pull request head SHA")
	}
	r.HeadSHA = strings.ToLower(r.HeadSHA)
	return nil
}

// pullRequest is pr.detail's value: the GitHub store's copy, without asking GitHub if it has
// one.
func (d Deps) pullRequest(ctx context.Context, t pageapi.PullRequestTarget) (*v1.GetPullRequestDetailResponse, error) {
	return answer(d.Gh.GetPullRequestDetail(ctx, connect.NewRequest(&v1.GetPullRequestDetailRequest{RepoSlug: t.Repo, Number: t.Number})))
}

// pullRequestAt is the pull request if its head is still the commit the page names.
func (d Deps) pullRequestAt(ctx context.Context, r pageapi.PullRequestRevision) (*v1.PullRequest, error) {
	res, err := d.pullRequest(ctx, r.PullRequestTarget)
	if err != nil {
		return nil, err
	}
	pr := res.GetDetail().GetPullRequest()
	if !strings.EqualFold(pr.GetHeadSha(), r.HeadSHA) {
		return nil, pageapi.Errorf(pageapi.Changed, "pull request head changed, refresh before reading files")
	}
	return pr, nil
}

// anotherViewer is a change of the GitHub account, which may see other things.
func (d Deps) anotherViewer() plugin.Change { return plugin.On[gh.ViewerUpdated](d.Bus, nil) }

// pullRequestMoved is each time that the fields which the lists show of the pull request change,
// whoever saw it first. The store tells it of those that somebody reads by PullRequests.
func (d Deps) pullRequestMoved(t pageapi.PullRequestTarget) plugin.Change {
	return plugin.On(d.Bus, func(e gh.PullRequestUpdated) bool { return e.Slug == t.Repo && e.Number == int(t.Number) })
}

// lease keeps the GitHub store following what a page watches: it stops polling what nobody
// has read for a while.
func lease() plugin.Change { return plugin.Every(gh.DefaultHotLease / 2) }

// detailFetched is each time the pull request has been fetched. Unless unchanged, only when
// that found something new.
func (d Deps) detailFetched(t pageapi.PullRequestTarget, unchanged bool) plugin.Change {
	return plugin.On(d.Bus, func(e gh.PullRequestDetailUpdated) bool {
		return e.Slug == t.Repo && e.Number == int(t.Number) && (unchanged || !e.Unchanged)
	})
}
