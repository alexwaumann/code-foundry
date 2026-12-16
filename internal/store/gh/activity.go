package gh

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"sync"
	"time"
)

// The viewer's GitHub activity, for the Pull Requests page and the worktree panel:
// the dashboards (open pull requests the viewer authored, is asked to review, or has
// reviewed; pull requests merged recently involving them), monthly stats, default-branch
// CI of tracked repositories, and the viewer's pull requests on watched branches. All of
// it is fetched by the poll (poll.go); this file holds the types, the branch watch API,
// and month arithmetic.

// Activity defaults.
const (
	// DefaultStatsInterval is the current month's stats cadence.
	DefaultStatsInterval = 15 * time.Minute
	// DefaultHistoryInterval is the closed months' cadence (they do not change; the
	// daily refetch catches late corrections). Missing months are fetched sooner.
	DefaultHistoryInterval = 24 * time.Hour
	DefaultBranchWatch     = 10 * time.Minute
	DefaultProjectsWatch   = 10 * time.Minute

	// statsMonths is how many months the stats hold: the current one and five closed.
	statsMonths = 6

	recentlyMergedWindow = 7 * 24 * time.Hour
)

// PullRequestState is GitHub's PullRequestState.
type PullRequestState string

// Pull request states.
const (
	PullRequestOpen   PullRequestState = "OPEN"
	PullRequestClosed PullRequestState = "CLOSED"
	PullRequestMerged PullRequestState = "MERGED"
)

// Commit count sources (MonthlyStats.CommitsSource).
const (
	CommitsFromSearch        = "search"
	CommitsFromContributions = "contributions"
)

// MonthCount is one calendar month (in the daemon's local time zone) of the viewer's
// activity.
type MonthCount struct {
	// Month is "YYYY-MM".
	Month   string `json:"month"`
	Commits int    `json:"commits"`
	Merged  int    `json:"merged"`
	// Source is where Commits came from (a CommitsFrom* value; "" when unknown), kept
	// per month because closed months are fetched apart from the current one.
	Source string `json:"source,omitempty"`
}

// MonthlyStats is the viewer's activity over the last statsMonths calendar months.
type MonthlyStats struct {
	// Months are newest first: Months[0] is the current month. Every one is present
	// once fetched (zero counts included).
	Months []MonthCount `json:"months"`
	// CommitsSource says where the commit counts came from: CommitsFromSearch, or the
	// contributionsCollection fallback when any month used it.
	CommitsSource string `json:"commitsSource,omitempty"`
	// FetchedAt is when the current month was last fetched.
	FetchedAt time.Time `json:"fetchedAt"`
	// ClosedAt is when the closed months were last fetched (DefaultHistoryInterval).
	ClosedAt  time.Time `json:"closedAt,omitzero"`
	LastError string    `json:"-"`
}

// Month returns the count for label ("YYYY-MM"), if held.
func (m MonthlyStats) Month(label string) (MonthCount, bool) {
	for _, c := range m.Months {
		if c.Month == label {
			return c, true
		}
	}
	return MonthCount{}, false
}

// Dashboard is the viewer's pull request dashboards across GitHub.
type Dashboard struct {
	// Open pull requests authored by the viewer, most recently updated first.
	Authored []PullRequest `json:"authored"`
	// Open pull requests requesting the viewer's review (directly or through a team).
	ReviewRequested []PullRequest `json:"reviewRequested"`
	// Open pull requests the viewer has reviewed and did not author, minus those in
	// ReviewRequested.
	Reviewed []PullRequest `json:"reviewed"`
	// Pull requests merged in the last 7 days that the viewer authored, reviewed, or is
	// assigned to.
	RecentlyMerged []PullRequest `json:"recentlyMerged"`
	// GitHub's match counts; the lists above are capped.
	AuthoredTotal        int `json:"authoredTotal"`
	ReviewRequestedTotal int `json:"reviewRequestedTotal"`
	ReviewedTotal        int `json:"reviewedTotal"`
	RecentlyMergedTotal  int `json:"recentlyMergedTotal"`
	// ReviewedListed is how many pull requests the reviewed search returned before those
	// in ReviewRequested were dropped from Reviewed: below ReviewedTotal, the search was
	// cut at its page size, so a pull request missing from Reviewed may still be one the
	// viewer reviewed (docs/notes/notifications-github.md). 0 in a cache written before.
	ReviewedListed int `json:"reviewedListed,omitempty"`
	// ReviewedElsewhere is how many of those were dropped: ReviewedTotal counts them too.
	ReviewedElsewhere int `json:"reviewedElsewhere,omitempty"`
	// FetchedAt is when the lists were last confirmed by a poll (every successful poll
	// moves it, without an event; see Polled).
	FetchedAt time.Time `json:"fetchedAt"`
	LastError string    `json:"-"`
	// Disabled is set while github.dashboards_enabled is off: the lists are empty and
	// not polled.
	Disabled bool `json:"-"`
	// Stats are the global monthly stats (fetched on their own cadence).
	Stats MonthlyStats `json:"-"`
}

// BranchCI is the check state of a branch's head commit.
type BranchCI struct {
	Branch      string      `json:"branch"`
	SHA         string      `json:"sha"`
	Headline    string      `json:"headline,omitempty"`
	CommittedAt time.Time   `json:"committedAt,omitzero"`
	Rollup      CheckRollup `json:"rollup"`
	// Failing lists the failed checks (failure, error, cancelled, timed out, ...).
	Failing []CheckRun `json:"failing,omitempty"`
	// FetchedAt is when a poll last confirmed this state.
	FetchedAt time.Time `json:"fetchedAt"`
	LastError string    `json:"-"`
}

// RepoActivity is the viewer's activity in one repository plus its default branch CI.
type RepoActivity struct {
	Stats         MonthlyStats
	DefaultBranch BranchCI
}

// BranchPullRequests are the viewer's pull requests (any state) whose head is a branch
// of the repository itself (not a fork), most recently updated first.
type BranchPullRequests struct {
	Slug         string        `json:"slug"`
	HeadRef      string        `json:"headRef"`
	PullRequests []PullRequest `json:"pullRequests"`
	FetchedAt    time.Time     `json:"fetchedAt"`
	LastError    string        `json:"-"`
}

// DashboardUpdated is published when the dashboards, the global stats, their errors, or
// the tracked set (which filters them) changed.
type DashboardUpdated struct {
	FetchedAt time.Time
}

// RepoActivityUpdated is published when a repository's stats or default branch CI (or
// either's error, or whether it is tracked) changed.
type RepoActivityUpdated struct {
	Slug      string
	FetchedAt time.Time
}

// BranchPullRequestsUpdated is published when a watched branch's pull requests (or its
// error) changed, including its first poll.
type BranchPullRequestsUpdated struct {
	Slug      string
	HeadRef   string
	FetchedAt time.Time
}

type branchKey struct{ slug, head string }

// branchWatches are the branches clients asked about recently, guarded by Store.mu.
type branchWatches map[branchKey]time.Time // last BranchPullRequests call

// branchStates holds the per-branch results as the poll left them (pr_lists.go), read by
// BranchPullRequests (API goroutines) and written by the worker.
type branchStates struct {
	mu sync.Mutex
	m  map[branchKey]BranchPullRequests
	// opened are pull requests that were opened since a poll may have seen the branch, the
	// last one first (pr_opened.go). They are in none of the lists of m.
	opened map[branchKey][]openedRow
}

func (b *branchStates) get(k branchKey) (BranchPullRequests, bool) {
	b.mu.Lock()
	defer b.mu.Unlock()
	st, ok := b.m[k]
	return st, ok
}

func (b *branchStates) set(k branchKey, st BranchPullRequests) {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.m[k] = st
}

// holding returns the lists that show one of the pull requests ids.
func (b *branchStates) holding(ids map[string]bool) []BranchPullRequests {
	b.mu.Lock()
	defer b.mu.Unlock()
	var out []BranchPullRequests
	add := func(k branchKey) {
		st := b.m[k]
		if st.PullRequests = b.shownLocked(k, st.PullRequests); slices.ContainsFunc(st.PullRequests, func(p PullRequest) bool { return ids[p.ID] }) {
			st.Slug, st.HeadRef = k.slug, k.head
			out = append(out, st)
		}
	}
	for k := range b.m {
		add(k)
	}
	for k := range b.opened {
		if _, polled := b.m[k]; !polled {
			add(k)
		}
	}
	return out
}

// setIfAbsent stores st unless the worker already did (a cache load racing a poll).
func (b *branchStates) setIfAbsent(k branchKey, st BranchPullRequests) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if _, ok := b.m[k]; !ok {
		b.m[k] = st
	}
}

// searchLogin is what the viewer searches use for the viewer: @me, or Options.SearchAs.
func (s *Store) searchLogin() string {
	if s.opts.SearchAs != "" {
		return s.opts.SearchAs
	}
	return "@me"
}

// viewerLogin is the login whose pull requests and contributions count: SearchAs, or
// the viewer's; empty until known.
func (s *Store) viewerLogin() string {
	if s.opts.SearchAs != "" {
		return s.opts.SearchAs
	}
	if v := s.Snapshot().Viewer.Viewer; v != nil {
		return v.Login
	}
	return ""
}

// BranchQuery identifies one repository branch for BranchesPullRequests.
type BranchQuery struct {
	Slug    string
	HeadRef string
}

// BranchPullRequests implements Service.
func (s *Store) BranchPullRequests(ctx context.Context, slug, head string) (BranchPullRequests, error) {
	res, err := s.BranchesPullRequests(ctx, []BranchQuery{{Slug: slug, HeadRef: head}})
	if err != nil {
		return BranchPullRequests{}, err
	}
	return res[0], nil
}

// BranchesPullRequests implements Service.
func (s *Store) BranchesPullRequests(ctx context.Context, queries []BranchQuery) ([]BranchPullRequests, error) {
	return s.branchesPullRequests(ctx, queries, false)
}

// branchesPullRequests is BranchesPullRequests. pushed: the branches just changed on
// GitHub (BranchPushed), so the poll is asked for at the push spacing whether or not
// they were watched, instead of within pollDebounce for a newly watched one.
func (s *Store) branchesPullRequests(ctx context.Context, queries []BranchQuery, pushed bool) ([]BranchPullRequests, error) {
	if len(queries) == 0 {
		return nil, nil
	}
	keys := make([]branchKey, len(queries))
	unique := make([]branchKey, 0, len(queries))
	seen := make(map[branchKey]bool, len(queries))
	for i, q := range queries {
		key, err := NormalizeSlug(q.Slug)
		if err != nil {
			return nil, err
		}
		head := strings.TrimSpace(q.HeadRef)
		if head == "" || len(head) > 255 {
			return nil, fmt.Errorf("%w: head branch %q", ErrInvalidArgument, head)
		}
		k := branchKey{key, head}
		keys[i] = k
		if !seen[k] {
			seen[k] = true
			unique = append(unique, k)
		}
	}

	results := make(map[branchKey]BranchPullRequests, len(unique))
	found := make(map[branchKey]bool, len(unique))
	for _, k := range unique {
		st, ok := s.branches.get(k)
		if !ok {
			var err error
			st, ok, err = loadActivityRow[BranchPullRequests](ctx, s.cache, activityBranchKey(k))
			if err != nil {
				s.log.Warn("gh cache read failed", "err", err)
			}
			if ok {
				s.branches.setIfAbsent(k, st)
				s.publish(s.everywhere(s.recordRows(k.slug, st.PullRequests, st.FetchedAt), fullKey{})...)
			}
		}
		results[k] = st
		found[k] = ok
	}

	interval := s.config().PollInterval
	now := s.opts.Now()
	needPoll := false
	s.mu.Lock()
	for _, k := range unique {
		_, watched := s.watches[k]
		s.watches[k] = now
		// A branch nobody polled recently goes into the next poll, soon.
		if !watched && (!found[k] || now.Sub(results[k].FetchedAt) >= interval) {
			needPoll = true
		}
	}
	switch {
	case pushed:
		s.pollAfterPushLocked(now)
	case needPoll:
		s.pollSoonLocked(now)
	}
	s.mu.Unlock()
	if needPoll || pushed {
		s.nudge()
	}

	out := make([]BranchPullRequests, len(queries))
	for i, k := range keys {
		st := results[k]
		st.PullRequests = s.branches.shown(k, st.PullRequests)
		s.records.fill(&st.PullRequests)
		st.Slug, st.HeadRef = k.slug, k.head
		out[i] = st
	}
	return out, nil
}

// keepViewerFingerprints keeps pull requests from the repository itself (a fork's
// branch of the same name is someone else's) authored by login (any case; empty keeps
// every author).
func keepViewerFingerprints(fps []prFingerprint, login string) []prFingerprint {
	out := make([]prFingerprint, 0, len(fps))
	for _, f := range fps {
		if f.IsCross || (login != "" && !strings.EqualFold(f.Author, login)) {
			continue
		}
		out = append(out, f)
	}
	return out
}

// ---- months --------------------------------------------------------------------

// searchTimeLayout is an ISO 8601 timestamp with offset, which GitHub search date
// qualifiers accept (verified for merged: and author-date:).
const searchTimeLayout = "2006-01-02T15:04:05-07:00"

// monthWindow is one calendar month in now's location: [Start, End] with End one
// second before the next month starts (search ranges are inclusive).
type monthWindow struct {
	Start, End time.Time
	Label      string // YYYY-MM
}

func (w monthWindow) searchRange() string {
	return w.Start.Format(searchTimeLayout) + ".." + w.End.Format(searchTimeLayout)
}

// contains reports whether t falls in the month.
func (w monthWindow) contains(t time.Time) bool {
	return !t.Before(w.Start) && !t.After(w.End)
}

// next is when the month after w starts.
func (w monthWindow) next() time.Time { return w.End.Add(time.Second) }

// monthWindows returns the n months up to the one containing now, newest first, in
// now's location.
func monthWindows(now time.Time, n int) []monthWindow {
	start := time.Date(now.Year(), now.Month(), 1, 0, 0, 0, 0, now.Location())
	out := make([]monthWindow, n)
	for i := range out {
		s := start.AddDate(0, -i, 0)
		out[i] = monthWindow{Start: s, End: s.AddDate(0, 1, 0).Add(-time.Second), Label: s.Format("2006-01")}
	}
	return out
}

// closedDue reports whether st's closed months must be fetched: some are missing, they
// were last fetched before the newest of them closed (a month rolled over), or
// DefaultHistoryInterval has passed.
func closedDue(st MonthlyStats, windows []monthWindow, now time.Time, interval time.Duration) bool {
	if st.ClosedAt.IsZero() || st.ClosedAt.Before(windows[0].Start) || now.Sub(st.ClosedAt) >= interval {
		return true
	}
	for _, w := range windows[1:] {
		if _, ok := st.Month(w.Label); !ok {
			return true
		}
	}
	return false
}

// mergeMonths lays fresh counts over prev, by month: one entry per window, newest
// first; a window in neither is zero.
func mergeMonths(windows []monthWindow, prev MonthlyStats, fresh []MonthCount) []MonthCount {
	out := make([]MonthCount, len(windows))
	for i, w := range windows {
		out[i] = MonthCount{Month: w.Label}
		if c, ok := prev.Month(w.Label); ok {
			out[i] = c
		}
		for _, c := range fresh {
			if c.Month == w.Label {
				out[i] = c
			}
		}
	}
	return out
}

// commitsSource is the stats' overall source: contributions when any month used it.
func commitsSource(months []MonthCount) string {
	src := ""
	for _, m := range months {
		switch m.Source {
		case CommitsFromContributions:
			return CommitsFromContributions
		case CommitsFromSearch:
			src = CommitsFromSearch
		}
	}
	return src
}
