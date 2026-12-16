package gh

import (
	"cmp"
	"maps"
	"slices"
	"strings"
	"time"
)

// Local mutations in the lists (docs/notes/perf-gh-mutation-patch-overlay.md). The
// dashboards and project lists are GitHub search results, and GitHub's search index trails
// a mutation by a minute or so: a poll right after MergePullRequest or
// SetPullRequestClosed still finds the pull request in the list of its old state.
//
// What such a write changed of the pull request itself is in its record at once and holds
// there against answers from before it (ownWrite, pr_record.go). A mark adds what the
// record cannot know: that the pull request belongs in another list. It stands until the
// searches agree, the record has another state (someone reopened it), or mergeMarkTTL
// passes.
//
// Both are for what clients see only. The poll's diffs (PullRequestChanged, the
// merged-this-month check) and the SQLite rows use the lists as the poll left them
// (polledLists), so a wake on "merged" or "closed" still fires when the poll sees it. A
// PullRequestChanged carries both rows: PullRequest as the poll saw it (the daemon's wakes
// read it) and Shown as the record has it (what clients get, so an event never takes back
// what the user just did).

// mergeMarkTTL bounds how long a local mutation overrides what GitHub says.
const mergeMarkTTL = 10 * time.Minute

// listMark is the state that this store gave a pull request, for the lists.
type listMark struct {
	id    string
	state PullRequestState // merged, closed or open (reopened)
	at    time.Time
	// origin is the open dashboard list that it was in before a local close, or
	// sectionAuthored when the viewer reopens their own that is in none.
	origin string
	// inDashboard: the dashboard had it when it was marked.
	inDashboard bool
}

// listMarks are the marks by pull request, guarded by Store.snapMu.
type listMarks map[fullKey]listMark

// set marks p (k), which a write of viewer gave its state, given the dashboard as the last
// poll left it.
func (ms listMarks) set(k fullKey, p PullRequest, polled Dashboard, viewer string, now time.Time) {
	m := ms[k]
	m.id, m.state, m.at = p.ID, p.State, now
	for i, l := range dashboardLists(polled) {
		if slices.ContainsFunc(l, m.is(k)) {
			m.inDashboard = true
			if open := []string{sectionAuthored, sectionReview, sectionReviewed}; i < len(open) && m.origin == "" {
				m.origin = open[i]
			}
		}
	}
	if m.state == PullRequestOpen && m.origin == "" && viewer != "" && strings.EqualFold(p.Author, viewer) {
		m.origin = sectionAuthored
	}
	ms[k] = m
}

// is matches the pull request m is of.
func (m listMark) is(k fullKey) func(PullRequest) bool {
	return func(p PullRequest) bool { return samePullRequest(p, k, m.id) }
}

func (m listMark) expired(now time.Time) bool { return now.Sub(m.at) >= mergeMarkTTL }

// settle drops the marks that a poll of the dashboards ends: their searches agree, or state
// (what the record has) is another by now.
func (ms listMarks) settle(d Dashboard, state func(fullKey) PullRequestState, now time.Time) {
	for k, m := range ms {
		open, merged := inLists(m.is(k), d.Authored, d.ReviewRequested, d.Reviewed), inLists(m.is(k), d.RecentlyMerged)
		if d.Disabled || m.expired(now) || state(k) != m.state || m.agrees(open, merged) && (m.state != PullRequestClosed || m.inDashboard) {
			delete(ms, k)
		}
	}
}

// settleProjects is settle for a poll of the project lists, which counts for what the
// dashboard does not have.
func (ms listMarks) settleProjects(p ProjectPullRequests, now time.Time) {
	for k, m := range ms {
		open, merged := inLists(m.is(k), p.Open.PullRequests), inLists(m.is(k), p.Merged.PullRequests)
		if m.expired(now) || !m.inDashboard && m.agrees(open, merged) {
			delete(ms, k)
		}
	}
}

// ordered are the pull requests marked, the first write first, so each comes out above those
// before it and the lists are the same from one call to the next.
func (ms listMarks) ordered() []fullKey {
	return slices.SortedFunc(maps.Keys(ms), func(a, b fullKey) int {
		return cmp.Or(ms[a].at.Compare(ms[b].at), cmp.Compare(a.slug, b.slug), cmp.Compare(a.number, b.number))
	})
}

// agrees reports whether lists that have the pull request or not are right about its state.
func (m listMark) agrees(inOpen, inMerged bool) bool {
	switch m.state {
	case PullRequestMerged:
		return inMerged && !inOpen
	case PullRequestClosed:
		return !inOpen
	}
	return inOpen
}

// row stands for the pull request in a list until its record fills it (records.fill).
func (m listMark) row(k fullKey) PullRequest {
	return PullRequest{ID: m.id, Repo: k.slug, Number: k.number}
}

// dashboard returns d with the marked pull requests in the lists of their state. d's slices
// are not changed.
func (ms listMarks) dashboard(d Dashboard, now time.Time) Dashboard {
	for _, k := range ms.ordered() {
		m := ms[k]
		if m.expired(now) || d.Disabled {
			continue
		}
		inOpen := inLists(m.is(k), d.Authored, d.ReviewRequested, d.Reviewed)
		if m.state != PullRequestOpen {
			dropRow(&d.Authored, &d.AuthoredTotal, m.is(k))
			dropRow(&d.ReviewRequested, &d.ReviewRequestedTotal, m.is(k))
			dropRow(&d.Reviewed, &d.ReviewedTotal, m.is(k))
			if m.state == PullRequestMerged && (m.inDashboard || inOpen) {
				addRow(&d.RecentlyMerged, &d.RecentlyMergedTotal, m, k)
			}
			continue
		}
		if inOpen || d.FetchedAt.IsZero() {
			continue
		}
		switch m.origin {
		case sectionAuthored:
			addRow(&d.Authored, &d.AuthoredTotal, m, k)
		case sectionReview:
			addRow(&d.ReviewRequested, &d.ReviewRequestedTotal, m, k)
		case sectionReviewed:
			addRow(&d.Reviewed, &d.ReviewedTotal, m, k)
		}
	}
	return d
}

// projects is dashboard for the project lists.
func (ms listMarks) projects(p ProjectPullRequests, now time.Time) ProjectPullRequests {
	for _, k := range ms.ordered() {
		m := ms[k]
		if m.expired(now) || m.state == PullRequestOpen || !inLists(m.is(k), p.Open.PullRequests) {
			continue
		}
		dropRow(&p.Open.PullRequests, &p.Open.Total, m.is(k))
		if m.state == PullRequestMerged {
			addRow(&p.Merged.PullRequests, &p.Merged.Total, m, k)
		}
	}
	return p
}

func inLists(is func(PullRequest) bool, lists ...[]PullRequest) bool {
	return slices.ContainsFunc(lists, func(l []PullRequest) bool { return slices.ContainsFunc(l, is) })
}

func dropRow(list *[]PullRequest, total *int, is func(PullRequest) bool) {
	if i := slices.IndexFunc(*list, is); i >= 0 {
		*list = slices.Concat((*list)[:i:i], (*list)[i+1:])
		*total = max(0, *total-1)
	}
}

func addRow(list *[]PullRequest, total *int, m listMark, k fullKey) {
	if !slices.ContainsFunc(*list, m.is(k)) {
		*list = append([]PullRequest{m.row(k)}, *list...)
		*total++
	}
}

// samePullRequest reports whether p is k: the same node id when both are known, else
// the same repository and number.
func samePullRequest(p PullRequest, k fullKey, id string) bool {
	if id != "" && p.ID != "" {
		return p.ID == id
	}
	slug, err := NormalizeSlug(p.Repo)
	return err == nil && slug == k.slug && p.Number == k.number
}

// wrote shows a change that this store made to k everywhere at once. The caller announces
// k's detail, which it patches next.
func (s *Store) wrote(k fullKey, w ownWrite) {
	o := s.records.write(k, w)
	if w.state != "" {
		viewer, now := s.viewerLogin(), s.opts.Now()
		s.updateSnapshot(func(*Snapshot) { s.marks.set(k, o.pr, s.polledLists.dashboard, viewer, now) })
	}
	s.announce(map[string]bool{o.pr.ID: true}, k)
	s.log.Debug("gh write shown before GitHub's lists have it", "pr", k.String())
}
