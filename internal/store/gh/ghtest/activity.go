package ghtest

import (
	"cmp"
	"context"
	"fmt"
	"slices"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
)

// known gives pull requests what the store knows of every one, whatever else a test left out,
// and their status and needs of the viewer that SetViewer set.
func (s *Store) known(prs []gh.PullRequest, requested []gh.PullRequest) []gh.PullRequest {
	prs = slices.Clone(prs)
	for i := range prs {
		p := &prs[i]
		p.URL = cmp.Or(p.URL, fmt.Sprintf("https://github.com/%s/pull/%d", p.Repo, p.Number))
		p.HeadSHA = cmp.Or(p.HeadSHA, "0123456789012345678901234567890123456789")
	}
	var viewer string
	if v := s.Snapshot().Viewer.Viewer; v != nil {
		viewer = v.Login
	}
	return shown(prs, viewer, requested)
}

// knownOne is known of one pull request, with the dashboard's review requests.
func (s *Store) knownOne(p gh.PullRequest) gh.PullRequest {
	return s.known([]gh.PullRequest{p}, s.Snapshot().Dashboard.ReviewRequested)[0]
}

// shown is prs with their status and needs of viewer as the store gives them, those in
// requested asking for the viewer's review.
func shown(prs []gh.PullRequest, viewer string, requested []gh.PullRequest) []gh.PullRequest {
	prs = slices.Clone(prs)
	for i, p := range prs {
		asked := slices.ContainsFunc(requested, func(r gh.PullRequest) bool { return r.Repo == p.Repo && r.Number == p.Number })
		prs[i] = gh.Shown(p, viewer, asked)
	}
	return prs
}

// Shown is d as the store shows it to viewer: each row with its status and needs, a pull
// request in ReviewRequested asking for the viewer's review wherever it is listed.
func Shown(d gh.Dashboard, viewer string) gh.Dashboard {
	asked := d.ReviewRequested
	d.Authored, d.ReviewRequested, d.Reviewed, d.RecentlyMerged = shown(d.Authored, viewer, asked), shown(d.ReviewRequested, viewer, asked),
		shown(d.Reviewed, viewer, asked), shown(d.RecentlyMerged, viewer, asked)
	return d
}

// SetDashboard replaces the dashboard (including its Stats) and publishes
// gh.DashboardUpdated.
func (s *Store) SetDashboard(d gh.Dashboard) {
	asked := d.ReviewRequested
	d.Authored, d.ReviewRequested, d.Reviewed, d.RecentlyMerged = s.known(d.Authored, asked), s.known(d.ReviewRequested, asked), s.known(d.Reviewed, asked), s.known(d.RecentlyMerged, asked)
	s.update(func(n *gh.Snapshot) { n.Dashboard = d })
	if s.bus != nil {
		bus.Publish(s.bus, gh.DashboardUpdated{FetchedAt: d.FetchedAt})
	}
}

// SetProjects replaces the project-wide lists and publishes gh.DashboardUpdated.
func (s *Store) SetProjects(p gh.ProjectPullRequests) {
	asked := s.Snapshot().Dashboard.ReviewRequested
	p.Open.PullRequests, p.Merged.PullRequests = s.known(p.Open.PullRequests, asked), s.known(p.Merged.PullRequests, asked)
	s.update(func(n *gh.Snapshot) { n.Projects = p })
	if s.bus != nil {
		bus.Publish(s.bus, gh.DashboardUpdated{FetchedAt: s.Snapshot().Dashboard.FetchedAt})
	}
}

// SetActivity replaces a repository's activity (keyed by slug) and publishes
// gh.RepoActivityUpdated.
func (s *Store) SetActivity(slug string, a gh.RepoActivity) {
	s.update(func(n *gh.Snapshot) {
		r := n.Repos[slug]
		r.Slug, r.Activity = slug, a
		n.Repos[slug] = r
	})
	if s.bus != nil {
		bus.Publish(s.bus, gh.RepoActivityUpdated{Slug: slug, FetchedAt: a.Stats.FetchedAt})
	}
}

// SetCanonicalSlug records that the repository slug is now named canon on GitHub
// (gh.RepoState.CanonicalSlug; "" for none).
func (s *Store) SetCanonicalSlug(slug, canon string) {
	s.update(func(n *gh.Snapshot) {
		r := n.Repos[slug]
		r.Slug, r.CanonicalSlug = slug, canon
		n.Repos[slug] = r
	})
}

// SetBranchPullRequests sets what BranchPullRequests returns for b.Slug and b.HeadRef
// and publishes gh.BranchPullRequestsUpdated.
func (s *Store) SetBranchPullRequests(b gh.BranchPullRequests) {
	b.PullRequests = s.known(b.PullRequests, s.Snapshot().Dashboard.ReviewRequested)
	s.mu.Lock()
	s.branch[b.Slug+"@"+b.HeadRef] = b
	s.mu.Unlock()
	if s.bus != nil {
		bus.Publish(s.bus, gh.BranchPullRequestsUpdated{Slug: b.Slug, HeadRef: b.HeadRef, FetchedAt: b.FetchedAt})
	}
}

// BranchPullRequests implements gh.Service. Unknown branches return an empty,
// never-fetched result, like the real store before its first poll.
func (s *Store) BranchPullRequests(_ context.Context, slug, head string) (gh.BranchPullRequests, error) {
	key, err := gh.NormalizeSlug(slug)
	if err != nil {
		return gh.BranchPullRequests{}, err
	}
	head = strings.TrimSpace(head)
	if head == "" {
		return gh.BranchPullRequests{}, fmt.Errorf("%w: empty head", gh.ErrInvalidArgument)
	}
	s.record("branch %s %s", key, head)
	s.mu.Lock()
	defer s.mu.Unlock()
	b, ok := s.branch[key+"@"+head]
	if !ok {
		b = gh.BranchPullRequests{Slug: key, HeadRef: head}
	}
	return b, nil
}

// BranchesPullRequests implements gh.Service.
func (s *Store) BranchesPullRequests(_ context.Context, queries []gh.BranchQuery) ([]gh.BranchPullRequests, error) {
	if len(queries) == 0 {
		return nil, nil
	}
	type pair struct{ slug, head string }
	norm := make([]pair, len(queries))
	seen := make(map[pair]bool, len(queries))
	var unique []pair
	for i, q := range queries {
		key, err := gh.NormalizeSlug(q.Slug)
		if err != nil {
			return nil, err
		}
		head := strings.TrimSpace(q.HeadRef)
		if head == "" {
			return nil, fmt.Errorf("%w: empty head", gh.ErrInvalidArgument)
		}
		p := pair{key, head}
		norm[i] = p
		if !seen[p] {
			seen[p] = true
			unique = append(unique, p)
		}
	}
	s.record("branches %d", len(unique))
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]gh.BranchPullRequests, len(queries))
	for i, p := range norm {
		b, ok := s.branch[p.slug+"@"+p.head]
		if !ok {
			b = gh.BranchPullRequests{Slug: p.slug, HeadRef: p.head}
		}
		out[i] = b
	}
	return out, nil
}

// WatchProjects implements gh.Service.
func (s *Store) WatchProjects() {
	s.record("watch_projects")
}
