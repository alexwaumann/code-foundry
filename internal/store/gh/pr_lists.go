package gh

import (
	"maps"
	"slices"
)

// The lists that show pull requests: the dashboards and the project lists
// (Snapshot.Dashboard, Snapshot.Projects) and the branch lists (BranchPullRequests). A list
// owns which pull requests it holds, their order, its totals and the state of its fetch.
// The pull requests in it are their records' (pr_record.go), so they agree with every other
// list and with the details.
//
// Each list is kept twice. As the last poll left it, rows and all (polledLists, branchStates):
// the next poll compares with that to say what changed (PullRequestChanged), and SQLite
// holds it. And as it is shown: with the rows of the records, and the pull requests that this
// store wrote to in the lists where that put them (listMarks). Only the second one moves
// between two regular polls, so a change that something else saw first is still announced
// by the next poll, once.

// polledLists are the dashboards and project lists as the last poll left them. Only the
// worker changes them, under Store.snapMu.
type polledLists struct {
	dashboard Dashboard
	projects  ProjectPullRequests
	// failed are the sections of dashboard that the last poll got no answer for: their rows are
	// from an earlier one.
	failed map[string]bool
	// elsewhere are the node ids of the pull requests that the viewer reviewed and that
	// dashboard.Reviewed leaves out, being in ReviewRequested too.
	elsewhere map[string]bool
}

// holding says which of the searches found the pull request that is matches.
func (l polledLists) holding(is func(PullRequest) bool) map[string]bool {
	in := func(rows []PullRequest) bool { return slices.ContainsFunc(rows, is) }
	d, p := l.dashboard, l.projects
	return map[string]bool{
		sectionAuthored: in(d.Authored),
		sectionReview:   in(d.ReviewRequested),
		sectionReviewed: in(d.Reviewed) ||
			slices.ContainsFunc(d.ReviewRequested, func(p PullRequest) bool { return l.elsewhere[p.ID] && is(p) }),
		sectionMerged:        in(d.RecentlyMerged),
		sectionProjectOpen:   in(p.Open.PullRequests),
		sectionProjectMerged: in(p.Merged.PullRequests),
	}
}

// searched is which request, if any, just brought the polled lists.
type searched int

const (
	noSearch searched = iota
	searchedDashboard
	searchedProjects
)

// updateLists lets fn change the polled lists, the marks and the fetch state in n's lists,
// and publishes the lists as they are shown then. It reports whether that differs from
// before in more than the fetch time.
func (s *Store) updateLists(by searched, fn func(n *Snapshot, v viewpoint)) (changed bool) {
	v := viewpoint{login: s.viewerLogin(), tracked: map[string]bool{}, now: s.opts.Now()}
	for _, slug := range s.projectSlugs() {
		v.tracked[slug] = true
	}
	s.updateSnapshot(func(n *Snapshot) {
		dashboard, projects := n.Dashboard, n.Projects
		fn(n, v)
		for k, m := range s.marks {
			p, _ := s.records.get(k)
			m.place(p, v)
		}
		s.marks.settle(s.polledLists, by, v.now)
		d, p := s.marks.shownDashboard(s.polledLists), s.marks.shownProjects(s.polledLists)
		d.FetchedAt, d.LastError, d.Stats = n.Dashboard.FetchedAt, n.Dashboard.LastError, n.Dashboard.Stats
		p.FetchedAt, p.LastError = n.Projects.FetchedAt, n.Projects.LastError
		s.records.fill(&d.Authored, &d.ReviewRequested, &d.Reviewed, &d.RecentlyMerged, &p.Open.PullRequests, &p.Merged.PullRequests)
		n.Dashboard, n.Projects = d, p
		changed = !sameDashboard(dashboard, d) || !sameProjects(projects, p)
	})
	return changed
}

// polledRows are the rows that a poll leaves in a list for what it found there (fps): what
// it fetched, else what is known of that updatedAt with the state, head and checks that the
// poll saw. known are the rows of the last poll by node id. They keep what this store wrote
// since out of the poll's diffs, so a row is the record's only when a read saw more than
// they have. refused are the node ids whose fingerprints the records did not take, being
// older than what GitHub said before: such a row stays as it was, or the poll would announce
// the way back and the next one the change again.
func (s *Store) polledRows(fps []prFingerprint, refused map[string]bool, fetched, known map[string]PullRequest) []PullRequest {
	out := make([]PullRequest, 0, len(fps))
	for _, f := range fps {
		p, ok := fetched[f.ID]
		if ok {
			out = append(out, p)
			continue
		}
		p, ok = known[f.ID]
		if read, was := s.records.lastRead(f.ID); was {
			if !ok || p.Partial || !refused[f.ID] && !p.UpdatedAt.Equal(f.UpdatedAt) && !read.UpdatedAt.Before(f.UpdatedAt) {
				p = read
			}
			// Nothing is made of a change of these, and SQLite gets them.
			p.Mergeable, p.MergeStateStatus, ok = read.Mergeable, read.MergeStateStatus, true
		}
		if !ok {
			out = append(out, f.placeholder())
			continue
		}
		if !refused[f.ID] {
			// A failed detail fetch must not report an old state as current: wake
			// subscriptions act on this row, so a reopened pull request would read as still
			// closed.
			p.State, p.HeadSHA = f.State, f.HeadSHA
			if f.HasChecks {
				p.Checks = f.Checks
			}
		}
		out = append(out, p)
	}
	return out
}

// announce tells clients of the pull requests changed (node ids) to look again: those that
// show a list with one or follow one, and those of the details, but for the detail of skip, whose caller
// does that.
func (s *Store) announce(changed map[string]bool, skip fullKey) {
	s.announceLists(changed)
	s.announceDetails(changed, skip)
}

func (s *Store) announceLists(changed map[string]bool) {
	if len(changed) == 0 {
		return
	}
	if s.updateLists(noSearch, func(*Snapshot, viewpoint) {}) {
		publish(s, DashboardUpdated{FetchedAt: s.Snapshot().Dashboard.FetchedAt})
	}
	s.announceBranches(changed)
}

func (s *Store) announceBranches(changed map[string]bool) {
	for _, st := range s.branches.holding(changed) {
		publish(s, BranchPullRequestsUpdated{Slug: st.Slug, HeadRef: st.HeadRef, FetchedAt: st.FetchedAt})
	}
}

func (s *Store) announceDetails(changed map[string]bool, skip fullKey) {
	s.announceFollowed(changed)
	for _, k := range s.full.showing(changed) {
		if k != skip {
			publish(s, PullRequestDetailUpdated{Slug: k.slug, Number: k.number})
		}
	}
}

// show is announce for one pull request, of which something else than a poll told. It is in
// the lists by then also if it was just opened.
func (s *Store) show(skip fullKey, o observed) {
	if o.changed {
		s.listOpened(o.pr)
		s.announce(map[string]bool{o.pr.ID: true}, skip)
	}
	if o.merged {
		s.announceMerged(o.pr, false)
	}
}

// pruneRecords drops the records used longest ago beyond recordsMax, but none of a pull
// request that a list, a mark or a cached detail holds or that somebody follows.
func (s *Store) pruneRecords() {
	held := map[string]bool{}
	add := func(prs ...PullRequest) {
		for _, p := range prs {
			held[p.ID] = true
		}
	}
	s.snapMu.Lock()
	lists := s.polledLists
	for _, m := range s.marks {
		held[m.id] = true
	}
	s.snapMu.Unlock()
	eachKnownPullRequest(lists.dashboard, &s.branches, func(p PullRequest) { held[p.ID] = true })
	add(s.branches.openedNow()...)
	add(lists.projects.Open.PullRequests...)
	add(lists.projects.Merged.PullRequests...)
	s.full.mu.Lock()
	for _, e := range s.full.m {
		add(e.d.PullRequest)
	}
	s.full.mu.Unlock()
	s.prDetails.mu.Lock()
	for _, e := range s.prDetails.m {
		add(e.d.PullRequest)
	}
	s.prDetails.mu.Unlock()
	s.mu.Lock()
	followed := slices.Collect(maps.Keys(s.followed))
	s.mu.Unlock()
	for _, k := range followed {
		p, _ := s.records.get(k)
		add(p)
	}
	s.records.prune(recordsMax, held)
}
