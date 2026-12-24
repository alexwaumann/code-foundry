package pageop

import (
	"cmp"
	"context"
	"errors"
	"slices"
	"strconv"
	"strings"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.PRList, prList{d}) })
}

// prList is the pull requests the app knows, from the GitHub store's polls: the user's lists,
// those of the user's projects, which are polled only while somebody asks for them, or those of
// one branch, which a read asks to be polled and never waits for.
type prList struct{ Deps }

func (prList) Normalize(a *pageapi.PRListArgs) error {
	if a.Repo != "" {
		if err := normalizeRepo(&a.Repo); err != nil {
			return err
		}
	}
	// The store trims the name and publishes it trimmed.
	a.Branch, a.Query = strings.TrimSpace(a.Branch), strings.TrimSpace(a.Query)
	switch {
	case a.Branch == "":
	case a.Repo == "":
		return errors.New("a branch is one of a repo: give repo too")
	case a.Relation != "":
		return errors.New("a branch's pull requests are of any relation: give no relation with branch")
	case len(a.Branch) > 255 || strings.ContainsAny(a.Branch, "\x00\r\n"):
		return errors.New("expected a branch name")
	}
	return nil
}

func (p prList) Read(ctx context.Context, a pageapi.PRListArgs) (pageapi.PullRequestList, error) {
	// A watch gets what the polls bring: polling at each of its reads would be a poll of its
	// own, each answer a reason for the next.
	if a.Fresh && !plugin.Followed(ctx) {
		if err := p.PullRequests.PollLists(ctx); err != nil {
			return pageapi.PullRequestList{}, &pageapi.Error{Code: failure(err), Err: err}
		}
	}
	v, err := answer(p.Gh.GetViewer(ctx, connect.NewRequest(&v1.GetViewerRequest{})))
	if err != nil {
		return pageapi.PullRequestList{}, err
	}
	out := pageapi.PullRequestList{Account: account(v.GetViewer()), Authenticated: v.GetAuthenticated(), TrackedRepos: []string{}}
	exact := false // the total is GitHub's
	if a.Branch != "" {
		b, err := answer(p.Gh.GetBranchPullRequests(ctx, connect.NewRequest(&v1.GetBranchPullRequestsRequest{RepoSlug: a.Repo, HeadRef: a.Branch})))
		if err != nil {
			return pageapi.PullRequestList{}, err
		}
		out.Items, out.FetchedAt, out.Error = pullRequestsOf(b.GetPullRequests()), timeOf(b.GetFetchedAt()), b.GetLastError()
	} else {
		d, err := answer(p.Gh.GetDashboard(ctx, connect.NewRequest(&v1.GetDashboardRequest{WatchProjects: a.Relation == "project"})))
		if err != nil {
			return pageapi.PullRequestList{}, err
		}
		out.Disabled, out.Stats = d.GetDashboardsDisabled(), activityOf(d.GetStats())
		out.TrackedRepos = append(out.TrackedRepos, d.GetTrackedSlugs()...)
		out.FetchedAt, out.Error = timeOf(d.GetFetchedAt()), d.GetLastError()
		lists := map[pageapi.PRRelation]pageapi.PullRequests{
			"authored":         cutList(d.GetAuthored(), d.GetAuthoredTotal()),
			"review-requested": cutList(d.GetReviewRequested(), d.GetReviewRequestedTotal()),
			"reviewed":         cutList(d.GetReviewed(), d.GetReviewedTotal()),
			"merged":           cutList(d.GetRecentlyMerged(), d.GetRecentlyMergedTotal()),
		}
		switch a.Relation {
		case "":
			for _, r := range []pageapi.PRRelation{"authored", "review-requested", "reviewed", "merged"} {
				out.Items = appendNew(out.Items, lists[r].Items)
				out.More = out.More || lists[r].More
			}
			slices.SortStableFunc(out.Items, func(x, y pageapi.PullRequest) int { return y.UpdatedAt.Compare(x.UpdatedAt) })
		case "project":
			out.FetchedAt, out.Error = timeOf(d.GetProjectsFetchedAt()), d.GetProjectsLastError()
			for _, l := range []struct {
				state pageapi.PullRequestState
				list  *v1.ProjectPullRequests
			}{{"open", d.GetProjectOpen()}, {"merged", d.GetProjectMerged()}} {
				if l.list == nil || a.State != "" && a.State != l.state {
					continue
				}
				prs := l.list.GetPullRequests()
				out.Items = append(out.Items, pullRequestsOf(prs)...)
				total := max(l.list.GetTotalCount(), int32(len(prs)))
				out.More, out.Total = out.More || int(total) > len(prs), out.Total+total
				if a.State != "" {
					out.SearchURL = l.list.GetSearchUrl()
				}
			}
			exact = true
		default:
			l := lists[a.Relation]
			out.Items, out.More, out.Total, exact = l.Items, l.More, l.Total, true
		}
	}
	// Without an account there are no lists to fetch: that is why.
	out.Error = cmp.Or(out.Error, v.GetLastError())
	if out.Items == nil {
		out.Items = []pageapi.PullRequest{}
	}
	if kept := slices.DeleteFunc(slices.Clone(out.Items), func(pr pageapi.PullRequest) bool { return !matches(pr, a) }); len(kept) != len(out.Items) || !exact {
		// GitHub's count is of the list before it was narrowed.
		out.Items, out.Total = kept, int32(len(kept))
	}
	if a.Limit != nil && len(out.Items) > int(*a.Limit) {
		out.Items, out.More = out.Items[:*a.Limit], true
	}
	return out, nil
}

// appendNew appends to list those of more that it does not have, the first of each kept.
func appendNew(list, more []pageapi.PullRequest) []pageapi.PullRequest {
	for _, pr := range more {
		if !slices.ContainsFunc(list, func(x pageapi.PullRequest) bool { return x.Number == pr.Number && strings.EqualFold(x.Repo, pr.Repo) }) {
			list = append(list, pr)
		}
	}
	return list
}

// matches reports whether pr is one that a asks for, beyond its list.
func matches(pr pageapi.PullRequest, a pageapi.PRListArgs) bool {
	if a.Repo != "" && !strings.EqualFold(pr.Repo, a.Repo) || a.State != "" && pr.State != a.State {
		return false
	}
	if a.Query == "" {
		return true
	}
	if n, err := strconv.Atoi(strings.TrimPrefix(a.Query, "#")); err == nil {
		return int(pr.Number) == n
	}
	title := strings.ToLower(pr.Title)
	for _, w := range strings.Fields(strings.ToLower(a.Query)) {
		if !strings.Contains(title, w) {
			return false
		}
	}
	return true
}

func (p prList) Changes(a pageapi.PRListArgs) []plugin.Change {
	out := []plugin.Change{p.anotherViewer()}
	if a.Branch != "" {
		// A branch stays in the poll for a while after each read.
		return append(out, lease(),
			plugin.On(p.Bus, func(e gh.BranchPullRequestsUpdated) bool { return e.Slug == a.Repo && e.HeadRef == a.Branch }))
	}
	out = append(out,
		plugin.On[gh.DashboardUpdated](p.Bus, nil),
		// A first poll that finds nothing, and one that moves only the time of the last
		// fetch, publish no DashboardUpdated.
		plugin.On[gh.Polled](p.Bus, nil),
	)
	if a.Relation == "project" {
		// The projects' lists are polled only while somebody asks for them.
		out = append(out, lease())
	}
	return out
}
