package gh

import (
	"cmp"
	"context"
	"errors"
	"maps"
	"slices"
	"sync"
	"time"
)

// Pull requests that somebody follows one by one: the fields that the lists show of them
// (PullRequestSummary), or the checks (PullRequestChecks).
//
// Such a pull request may be in no list and have no detail open, so nothing else would poll
// it. Each read keeps it in the poll for followLease: as one node in the request that goes
// out anyway, and only when neither a dashboard list nor a watched branch of that request has
// it already. Its fingerprint then goes the way of all others: into the record, with a detail
// request when it moved. It is in no list by that, wakes no thread and is nobody's "appeared".
// While its checks run it is also one of those that the fast poll asks for (hot_poll.go),
// after the ones with an open detail.

const (
	// followLease is how long a read keeps a pull request in the poll.
	followLease = DefaultHotLease
	// followMax is how many the poll asks for by themselves, the ones read last: GitHub takes
	// no more node ids at a time.
	followMax = 100
	// checksCacheMax bounds the lists of check runs in memory. The least recently read go
	// first.
	checksCacheMax = 128
)

// PullRequestUpdated says that the shared fields of a pull request that somebody follows
// (PullRequestSummary, PullRequestChecks) are not what they were. Slug is the name it is
// followed by. Read it again.
type PullRequestUpdated struct {
	Slug   string
	Number int
}

// PullRequestSummary implements Service.
func (s *Store) PullRequestSummary(ctx context.Context, slug string, number int) (PullRequest, error) {
	k, err := fullKeyOf(slug, number)
	if err != nil {
		return PullRequest{}, err
	}
	return s.follow(ctx, k)
}

// follow returns k's pull request as every list shows it and keeps it polled. It waits for
// GitHub only when nothing is known of it.
func (s *Store) follow(ctx context.Context, k fullKey) (PullRequest, error) {
	now := s.opts.Now()
	s.mu.Lock()
	at, was := s.followed[k]
	was = was && now.Sub(at) <= followLease
	s.followed[k] = now // first, or a change after the read below would be told to nobody
	s.mu.Unlock()
	p, ok := s.records.get(k)
	if !ok || p.ID == "" {
		d, err := s.PullRequest(ctx, k.slug, k.number)
		if err != nil {
			return PullRequest{}, err
		}
		if p, ok = s.records.get(k); !ok || p.ID == "" {
			p = d.PullRequest
		}
	}
	if !was && !s.records.toldSince(k, now.Add(-confirmWindow(s.pollCadence(s.config())))) {
		s.pollSoon()
	}
	if p.State == PullRequestOpen && (p.Checks.State == RollupPending || unresolved(p)) {
		s.hot.follow(k, now, hotStateOf(p))
		s.armHotPoll(now)
	}
	return p, nil
}

// followedIDs are the node ids the poll asks for by themselves: the pull requests followed
// that no list of plan has had so far. One that leaves its list is asked for by the next poll.
// Worker goroutine only.
func (s *Store) followedIDs(plan *pollPlan, now time.Time) []string {
	s.mu.Lock()
	maps.DeleteFunc(s.followed, func(_ fullKey, at time.Time) bool { return now.Sub(at) > followLease })
	all := maps.Clone(s.followed)
	s.mu.Unlock()
	if len(all) == 0 {
		return nil
	}
	listed := map[string]bool{}
	add := func(rows []PullRequest) {
		for _, p := range rows {
			listed[p.ID] = true
		}
	}
	if d := s.polledLists.dashboard; len(plan.sections) > 0 && !d.Disabled {
		add(d.Authored)
		add(d.ReviewRequested)
		add(d.Reviewed)
	}
	for _, r := range plan.repos {
		for _, head := range r.branches {
			st, _ := s.branches.get(branchKey{r.slug, head})
			add(st.PullRequests)
		}
	}
	keys := slices.SortedFunc(maps.Keys(all), func(a, b fullKey) int {
		return cmp.Or(all[b].Compare(all[a]), cmp.Compare(a.slug, b.slug), cmp.Compare(a.number, b.number))
	})
	var ids []string
	for _, k := range keys {
		p, _ := s.records.get(k)
		if p.ID == "" || listed[p.ID] {
			continue
		}
		listed[p.ID] = true // it may be followed by two names
		if ids = append(ids, p.ID); len(ids) == followMax {
			break
		}
	}
	return ids
}

// announceFollowed tells those that follow one of the pull requests changed (node ids).
func (s *Store) announceFollowed(changed map[string]bool) {
	if len(changed) == 0 {
		return
	}
	s.mu.Lock()
	keys := slices.Collect(maps.Keys(s.followed))
	s.mu.Unlock()
	for _, k := range keys {
		if p, _ := s.records.get(k); changed[p.ID] {
			publish(s, PullRequestUpdated{Slug: k.slug, Number: k.number})
		}
	}
}

// ---- the checks ------------------------------------------------------------------

// checksCopy is the check runs of one commit as they were fetched.
type checksCopy struct {
	head      string
	rollup    CheckRollup
	runs      []CheckRun
	truncated bool
	at        time.Time
	seq       uint64
	used      uint64
}

// detail is the copy as PullRequest gives one, for the pull request p.
func (c checksCopy) detail(p PullRequest) PullRequestDetail {
	if p.HeadSHA != c.head { // the checks are still the older commit's
		p.HeadSHA, p.Checks, p.Revision = c.head, c.rollup, 0
	}
	return clonePullRequestDetail(PullRequestDetail{PullRequest: p, Checks: c.runs, ChecksTruncated: c.truncated, FetchedAt: c.at})
}

// checksCache is the zero value ready to use.
type checksCache struct {
	mu   sync.Mutex
	m    map[fullKey]checksCopy
	used uint64
}

func (c *checksCache) get(k fullKey) (checksCopy, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	e, ok := c.m[k]
	if ok {
		c.used++
		e.used = c.used
		c.m[k] = e
	}
	return e, ok
}

// land stores e unless the copy held is the answer to a later request.
func (c *checksCache) land(k fullKey, e checksCopy) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if old, ok := c.m[k]; ok && old.seq > e.seq {
		return
	}
	if c.m == nil {
		c.m = map[fullKey]checksCopy{}
	}
	c.used++
	e.used = c.used
	c.m[k] = e
	for len(c.m) > checksCacheMax {
		oldest := k
		for key, e := range c.m {
			if e.used < c.m[oldest].used {
				oldest = key
			}
		}
		delete(c.m, oldest)
	}
}

// PullRequestChecks implements Service. The poll has the counts of the checks, so the runs are
// read again only when those or the head commit moved, with a request for nothing else.
func (s *Store) PullRequestChecks(ctx context.Context, slug string, number int) (PullRequestDetail, error) {
	k, err := fullKeyOf(slug, number)
	if err != nil {
		return PullRequestDetail{}, err
	}
	p, err := s.follow(ctx, k)
	if err != nil {
		return PullRequestDetail{}, err
	}
	held, ok := s.checks.get(k)
	if ok && s.checksCurrent(k, held, p) {
		return held.detail(p), nil
	}
	fetched, err := submitRead(ctx, s, "checks|"+k.String(), func(ctx context.Context) (checksCopy, error) { return s.fetchChecks(ctx, k) })
	switch {
	case err == nil:
		if now, ok := s.records.get(k); ok {
			p = now
		}
		return fetched.detail(p), nil
	case !ok || errors.Is(err, ErrNotFound):
		// The commit may be gone after a force push that no poll has seen. The pull request
		// names the one it has now, and what was held last is there also without GitHub.
		return s.PullRequest(ctx, k.slug, k.number)
	case ctx.Err() != nil:
		return PullRequestDetail{}, err
	}
	d := held.detail(p)
	d.LastError = err.Error()
	return d, nil
}

// checksCurrent reports whether c is what GitHub has for p as far as a poll can tell.
func (s *Store) checksCurrent(k fullKey, c checksCopy, p PullRequest) bool {
	if c.head != p.HeadSHA || c.rollup != p.Checks {
		return false
	}
	now := s.opts.Now()
	switch age := now.Sub(c.at); {
	case age < s.opts.DetailTTL:
		return true
	case p.Checks.State == RollupPending, age >= confirmedMaxAge:
		// The counts do not tell everything: one that waited may run by now, and another may
		// have taken the place of one that ended.
		return false
	}
	return s.records.polledSince(k, now.Add(-confirmWindow(s.pollCadence(s.config()))))
}

// fetchChecks reads the check runs of k's head commit (checks.graphql), on the worker or the
// read lane.
func (s *Store) fetchChecks(ctx context.Context, k fullKey) (checksCopy, error) {
	p, _ := s.records.get(k)
	owner, name := splitSlug(k.slug)
	data, seq, sent, err := s.callMeta(ctx, queryChecks, map[string]any{"owner": owner, "name": name, "ref": p.HeadSHA, "after": nil})
	if err != nil {
		return checksCopy{}, err
	}
	page, err := decodeChecks(data)
	if err != nil {
		return checksCopy{}, err
	}
	runs, truncated, err := s.restOfChecks(ctx, k.slug, page)
	if err != nil {
		return checksCopy{}, err
	}
	sortRuns(runs)
	c := checksCopy{head: page.SHA, rollup: page.Rollup, runs: runs, truncated: truncated, at: s.opts.Now(), seq: seq}
	s.checks.land(k, c)
	if c.rollup != (CheckRollup{}) {
		// The counts are news to everybody who shows the pull request.
		p.HeadSHA, p.Checks = c.head, c.rollup
		s.show(fullKey{}, s.records.observe(k, answer{pr: p, has: hasChecks, seq: seq, at: sent}))
	}
	return c, nil
}
