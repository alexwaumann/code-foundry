package pageop

import (
	"context"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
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

func (p prDetail) Read(ctx context.Context, a pageapi.PullRequestTarget) (out pageapi.GetPullRequestDetailResponse, err error) {
	d, now, err := p.PullRequests.PullRequestDetail(ctx, a.Repo, int(a.Number))
	if err != nil {
		return out, &pageapi.Error{Code: failure(err), Err: err}
	}
	detail, err := pullRequestDetail(d, now)
	if err != nil {
		return out, err
	}
	return pageapi.GetPullRequestDetailResponse{Detail: &detail}, nil
}

// pullRequestDetail is the GitHub store's d as a page gets it. d has the pull request and its
// checks as one thing. After a push all of that is of the commit before, while the rest of the
// app shows the new one: so now, the pull request as everybody else has it, is the summary, and
// of d's pull request only what belongs to its commit is taken, under that commit's name.
func pullRequestDetail(d *v1.PullRequestDetail, now *v1.PullRequest) (out pageapi.PullRequestDetail, err error) {
	if out, err = sameFields[pageapi.PullRequestDetail](d); err != nil {
		return out, err
	}
	if out.Summary, err = sameFields[pageapi.PullRequest](now); err != nil {
		return out, err
	}
	if out.Commit, err = sameFields[pageapi.PullRequestAtCommit](d.GetPullRequest()); err != nil {
		return out, err
	}
	// What else the detail has of that commit. Two of its names say something else there.
	of, err := sameFields[struct {
		Checks          []pageapi.CheckRun          `json:"checks"`
		ChecksTruncated bool                        `json:"checksTruncated"`
		Commits         []pageapi.PullRequestCommit `json:"commits"`
		CommitCount     int32                       `json:"commitCount"`
	}](d)
	if err != nil {
		return out, err
	}
	c := &out.Commit
	c.IsHead = c.HeadSHA == out.Summary.HeadSHA
	c.CheckRuns, c.CheckRunsTruncated = of.Checks, of.ChecksTruncated
	c.Commits, c.CommitCount = of.Commits, of.CommitCount
	return out, nil
}

func (p prDetail) Changes(a pageapi.PullRequestTarget) []plugin.Change {
	return []plugin.Change{
		p.anotherViewer(),
		// One that found nothing new still ends the refresh that the value shows, and
		// moves its time.
		p.detailFetched(a, true),
		// The summary is pr.summary's, whoever reads that. The store tells of the two apart
		// for a detail that it no longer has in memory.
		p.pullRequestMoved(a),
		// As often as the app's own view of it reads (gui/frontend/src/stores/gh.ts). No poll
		// covers a pull request that is in no list, so only a read finds its copy too old. The
		// store decides: it asks GitHub at most once an interval, however many read.
		plugin.Every(gh.DefaultPollInterval),
	}
}
