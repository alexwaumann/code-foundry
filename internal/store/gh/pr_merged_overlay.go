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
// a mutation by a minute or so: a poll right after a merge, a close or a review still finds
// the pull request in the lists that it was in before.
//
// What such a write changed of the pull request itself is in its record at once and holds
// there against answers from before it (ownWrite, pr_record.go). A mark adds that the record
// now says which lists the pull request is in, for those that the write bears on and as far
// as the record can tell (membership). It stands until the searches agree, or for
// mergeMarkTTL.
//
// Both are for what clients see only. The poll's diffs (PullRequestChanged, the
// merged-this-month check) and the SQLite rows use the lists as the poll left them
// (polledLists), so a wake on "merged" or "closed" still fires when the poll sees it. A
// PullRequestChanged carries both rows: PullRequest as the poll saw it (the daemon's wakes
// read it) and Shown as the record has it (what clients get, so an event never takes back
// what the user just did).

// mergeMarkTTL bounds how long a local mutation overrides what GitHub says.
const mergeMarkTTL = 10 * time.Minute

// The lists that a write bears on, by the search that finds them.
var (
	dashboardSearches = []string{sectionAuthored, sectionReview, sectionReviewed, sectionMerged}
	projectSearches   = []string{sectionProjectOpen, sectionProjectMerged}

	// A new state may move it anywhere.
	stateLists = slices.Concat(dashboardSearches, projectSearches)
	// A review makes the pull request one that the viewer reviewed, and answers the request
	// for it.
	reviewLists = []string{sectionReview, sectionReviewed, sectionMerged, sectionProjectOpen}
	// The project list has none that the viewer is asked to review.
	requestLists = []string{sectionReview, sectionProjectOpen}
)

// listMark is a write of this store to a pull request, for the lists.
type listMark struct {
	id string
	at time.Time
	// about are the lists that the write bears on.
	about map[string]bool
	// was are the lists that had it before the write; before are those that it was in by its
	// record, also where a search had more than it lists.
	was, before map[string]bool
	// in says for the lists of about whether the pull request is in them now. One that the
	// record cannot tell is missing: it has what its search found.
	in map[string]bool
	// dashboard and projects are how the searches of each request stand to that.
	dashboard, projects agreement
}

// agreement is how the searches of one request stand to a mark.
type agreement struct {
	// differed: they had it otherwise since the mark was set, so that they are known to have
	// the write once they agree. Searches that agree from the start may be behind by more than
	// one write (closed and reopened), and then have the one in between still to come.
	differed bool
	// done: they have it, and what they find counts again.
	done bool
}

// listMarks are the marks by pull request, guarded by Store.snapMu.
type listMarks map[fullKey]*listMark

// set marks the pull request k (its node id is id) for a write that bears on the lists about.
// before is what membership said of it before the write.
func (ms listMarks) set(k fullKey, id string, about []string, before map[string]bool, polled polledLists, now time.Time) {
	m, again := ms[k]
	if !again {
		m = &listMark{about: map[string]bool{}, was: map[string]bool{}, before: before}
		ms[k] = m
	}
	m.id, m.at = id, now
	for section, has := range polled.holding(m.is(k)) {
		if has {
			m.was[section] = true
		}
	}
	for _, section := range about {
		m.about[section] = true
	}
	if !slices.Contains(about, sectionAuthored) {
		// The requests are others now: where it was says nothing of where it goes.
		delete(m.was, sectionReview)
		delete(m.was, sectionProjectOpen)
	}
	m.dashboard, m.projects = agreement{}, agreement{}
}

// is matches the pull request m is of.
func (m *listMark) is(k fullKey) func(PullRequest) bool {
	return func(p PullRequest) bool { return samePullRequest(p, k, m.id) }
}

// viewpoint is what the searches depend on besides the pull requests.
type viewpoint struct {
	login   string          // whose lists they are; "" while unknown
	tracked map[string]bool // the repositories of the project lists
	now     time.Time
}

// place says where the pull request, p by now, belongs.
func (m *listMark) place(p PullRequest, v viewpoint) {
	m.in = map[string]bool{}
	known := v.membership(p, m.was[sectionReviewed])
	for section := range m.about {
		if in, ok := known[section]; ok {
			m.in[section] = in
		} else if p.State == PullRequestOpen && m.was[section] && m.about[sectionAuthored] {
			m.in[section] = true // open again, and back where it was
		}
	}
}

// membership says which lists the search of each finds p in, and leaves out those that p does
// not tell. A request for a review by a team may be one for the viewer, who may be in it, and
// who is assigned is nowhere in p. reviewed: the viewer is known to have reviewed it.
func (v viewpoint) membership(p PullRequest, reviewed bool) map[string]bool {
	login, tracked, now := v.login, v.tracked[p.Repo], v.now
	in := map[string]bool{}
	if !tracked {
		in[sectionProjectOpen], in[sectionProjectMerged] = false, false
	}
	if p.State != PullRequestOpen {
		for _, section := range []string{sectionAuthored, sectionReview, sectionReviewed, sectionProjectOpen} {
			in[section] = false
		}
	}
	if p.State == PullRequestClosed {
		in[sectionMerged], in[sectionProjectMerged] = false, false
	}
	if login == "" || p.Author == "" || p.State == "" {
		return in
	}
	mine := strings.EqualFold(p.Author, login)
	reviewed = reviewed || p.reviewedBy(login)
	if p.State == PullRequestMerged {
		recent := p.MergedAt.After(now.Add(-recentlyMergedWindow))
		if tracked {
			in[sectionProjectMerged] = recent
		}
		if mine || reviewed || !recent {
			in[sectionMerged] = recent
		}
		return in
	}
	if p.State != PullRequestOpen {
		return in
	}
	// The reviews and the requests are the first detailNodes of each, and those of a closed
	// pull request are not read.
	whole := !p.Partial && !summaryOnly(p)
	requested := slices.ContainsFunc(p.ReviewRequests, func(r string) bool { return strings.EqualFold(r, login) })
	team := slices.ContainsFunc(p.ReviewRequests, func(r string) bool { return strings.Contains(r, "/") })
	notRequested := !requested && !team && whole && len(p.ReviewRequests) < detailNodes
	// GitHub leaves out the review of one who is asked for another.
	notReviewed := !reviewed && !requested && whole && len(p.LatestReviews) < detailNodes

	in[sectionAuthored], in[sectionMerged], in[sectionProjectMerged] = mine, false, false
	if requested || notRequested {
		in[sectionReview] = requested
	}
	if mine || reviewed || notReviewed {
		in[sectionReviewed] = reviewed && !mine
	}
	switch {
	case !tracked:
	case mine || reviewed || requested:
		in[sectionProjectOpen] = false
	case notReviewed && notRequested:
		in[sectionProjectOpen] = true
	}
	return in
}

// reviewedBy reports whether p has a review by login.
func (p PullRequest) reviewedBy(login string) bool {
	return login != "" && slices.ContainsFunc(p.LatestReviews, func(r Review) bool {
		return r.State != "PENDING" && strings.EqualFold(r.Author, login)
	})
}

// detailNodes is how many latest reviews and review requests a read of a pull request has
// (PullRequestDetail in queries/fragments.graphql).
const detailNodes = 10

// settle ends the marks that the request by just made good: its searches have the write, or
// enough time has passed. It comes after place. polled are the lists with what that found.
func (ms listMarks) settle(polled polledLists, by searched, now time.Time) {
	for k, m := range ms {
		has := polled.holding(m.is(k))
		expired := now.Sub(m.at) >= mergeMarkTTL
		check := func(a *agreement, searches []string, asked, off bool) {
			agree := !slices.ContainsFunc(searches, func(section string) bool {
				in, ok := m.in[section]
				return ok && in != has[section]
			})
			// off: there is no such list.
			a.done = a.done || off || asked && (expired || agree && a.differed)
			a.differed = a.differed || !agree
		}
		check(&m.dashboard, dashboardSearches, by == searchedDashboard, polled.dashboard.Disabled)
		check(&m.projects, projectSearches, by == searchedProjects, polled.projects.FetchedAt.IsZero())
		if m.dashboard.done && m.projects.done {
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

// row stands for the pull request in a list until its record fills it (records.fill).
func (m *listMark) row(k fullKey) PullRequest {
	return PullRequest{ID: m.id, Repo: k.slug, Number: k.number}
}

// shownDashboard returns the dashboard with the marked pull requests in the lists they belong
// in. The slices of l are not changed.
func (ms listMarks) shownDashboard(l polledLists) Dashboard {
	d := l.dashboard
	if d.Disabled || d.FetchedAt.IsZero() {
		return d
	}
	for _, k := range ms.ordered() {
		m := ms[k]
		if m.dashboard.done {
			continue
		}
		m.put(&d.Authored, &d.AuthoredTotal, sectionAuthored, k)
		m.put(&d.ReviewRequested, &d.ReviewRequestedTotal, sectionReview, k)
		m.put(&d.RecentlyMerged, &d.RecentlyMergedTotal, sectionMerged, k)
		m.putReviewed(&d, k, l.elsewhere[m.id])
	}
	return d
}

// shownProjects is shownDashboard for the project lists.
func (ms listMarks) shownProjects(l polledLists) ProjectPullRequests {
	p := l.projects
	if p.FetchedAt.IsZero() {
		return p
	}
	for _, k := range ms.ordered() {
		if m := ms[k]; !m.projects.done {
			m.put(&p.Open.PullRequests, &p.Open.Total, sectionProjectOpen, k)
			m.put(&p.Merged.PullRequests, &p.Merged.Total, sectionProjectMerged, k)
		}
	}
	return p
}

// put has the pull request in the list of section, or not, and in its total.
func (m *listMark) put(list *[]PullRequest, total *int, section string, k fullKey) {
	in, ok := m.in[section]
	if !ok {
		return
	}
	listed := slices.ContainsFunc(*list, m.is(k))
	*total = max(0, *total+step(listed, in, *total > len(*list) && m.before[section]))
	m.setRow(list, in, k)
}

// putReviewed is put for the pull requests that the viewer reviewed: the list leaves out those
// in ReviewRequested, and the counts have them. elsewhere: the last poll left it out for that.
func (m *listMark) putReviewed(d *Dashboard, k fullKey, elsewhere bool) {
	found := elsewhere || slices.ContainsFunc(d.Reviewed, m.is(k))
	in, ok := m.in[sectionReviewed]
	if !ok {
		in = found
	}
	requested := slices.ContainsFunc(d.ReviewRequested, m.is(k))
	m.setRow(&d.Reviewed, in && !requested, k)
	d.ReviewedTotal = max(0, d.ReviewedTotal+step(found, in, d.ReviewedTotal > d.ReviewedListed && m.before[sectionReviewed]))
	d.ReviewedListed = max(0, d.ReviewedListed+step(found, in, false))
	d.ReviewedElsewhere = max(0, d.ReviewedElsewhere+step(elsewhere, in && requested, false))
}

// step is what a count changes by for one that was listed or not, and is to be or not. below:
// the count has it although the search lists fewer. Such a one leaves the count with the next
// poll, as nothing in the list would tell that the search no longer has it.
func step(was, is, below bool) int {
	switch {
	case is && !was && !below:
		return 1
	case was && !is:
		return -1
	}
	return 0
}

func (m *listMark) setRow(list *[]PullRequest, in bool, k fullKey) {
	i := slices.IndexFunc(*list, m.is(k))
	switch {
	case in && i < 0:
		*list = append([]PullRequest{m.row(k)}, *list...)
	case !in && i >= 0:
		*list = slices.Concat((*list)[:i:i], (*list)[i+1:])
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

// markedIDs are the pull requests with a recent mark, the last ones written to if there are
// very many. The poll asks for them by themselves: the mark may be all that has one of them in
// a list, and the poll has to hear when somebody moves it on GitHub. Worker goroutine only.
func (s *Store) markedIDs(now time.Time) []string {
	s.snapMu.Lock()
	defer s.snapMu.Unlock()
	var ids []string
	for _, k := range s.marks.ordered() {
		if m := s.marks[k]; m.id != "" && now.Sub(m.at) < mergeMarkTTL && !slices.Contains(ids, m.id) {
			ids = append(ids, m.id)
		}
	}
	return ids[max(0, len(ids)-followMax/2):]
}
