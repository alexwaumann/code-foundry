package gh

import (
	"slices"
	"sync"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
)

// The check runs of a pull request's head are one record (checksCache), whichever request read
// them: the checks alone (PullRequestChecks), the detail (FullPullRequest, whole or checks
// only) or the lightweight read (PullRequest). Each lands what it read there (landRows), and
// each answers with the rows held there when they are of the head it shows and newer than its
// own (checksCache.newer), with how complete they are and why not. So the detail and the
// checks of one commit never disagree, and a refresh of one is a refresh of the other.
//
// A request's answer lands unless one sent after it already did, or it is of another commit
// than the pull request's head while the rows held are of the head: a read that started
// before a push and ends after it does not take the place of the new commit's checks.
//
// Rows that changed, also with the same counts (a check that waited runs now), are told to
// who reads them: PullRequestUpdated to those who follow the pull request, and
// PullRequestDetailUpdated to the detail of that commit.

// checksCopy is the check runs of one commit as they were fetched.
type checksCopy struct {
	head      string
	rollup    CheckRollup
	runs      []CheckRun
	truncated bool
	// err is why runs is not all of them: a later page failed.
	err  string
	at   time.Time
	seq  uint64
	used uint64
}

// detail is the copy as PullRequest gives one, for the pull request p.
func (c checksCopy) detail(p PullRequest) PullRequestDetail {
	if p.HeadSHA != c.head { // the checks are still the older commit's
		p.HeadSHA, p.Checks, p.Revision = c.head, c.rollup, 0
	}
	return clonePullRequestDetail(PullRequestDetail{PullRequest: p, Checks: c.runs, ChecksTruncated: c.truncated, FetchedAt: c.at, LastError: c.err})
}

// sameRows reports whether a reader would see the same in c as in o.
func (c checksCopy) sameRows(o checksCopy) bool {
	return c.head == o.head && c.truncated == o.truncated && c.err == o.err && sameCheckRuns(c.runs, o.runs)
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

// newer returns the rows held of k for head when they came with a later request than seq. A
// cache that is on its own (c nil) has none.
func (c *checksCache) newer(k fullKey, head string, seq uint64) (checksCopy, bool) {
	if c == nil {
		return checksCopy{}, false
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	e, ok := c.m[k]
	if !ok || head == "" || e.head != head || e.seq <= seq {
		return checksCopy{}, false
	}
	return e, true
}

// land stores e unless the copy held is the answer to a later request, or is of head, the pull
// request's head now, while e is not. changed: what a reader sees moved.
func (c *checksCache) land(k fullKey, e checksCopy, head string) (changed bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	old, ok := c.m[k]
	if ok && (old.seq > e.seq || head != "" && old.head == head && e.head != head) {
		return false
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
	return !ok || !old.sameRows(e)
}

// landRows lands c, what a request read of k's checks, and returns the events for who reads them
// when that changed them. The record has the answer of that request by then, so it knows the
// head. ownDetail: the caller tells the detail itself (fullLanded).
func (s *Store) landRows(k fullKey, c checksCopy, ownDetail bool) []bus.Event {
	p, _ := s.records.get(k)
	if !s.checks.land(k, c, p.HeadSHA) {
		return nil
	}
	var events []bus.Event
	s.mu.Lock()
	_, followed := s.followed[k]
	s.mu.Unlock()
	if followed {
		events = append(events, bus.Of(PullRequestUpdated{Slug: k.slug, Number: k.number}))
	}
	if e, ok := s.full.entry(k); ok && !ownDetail && e.d.PullRequest.HeadSHA == c.head {
		events = append(events, detailUpdated(k, false))
	}
	return events
}

// takeRows puts the rows c into a detail's checks, truncated and lastError. A detail whose fetch
// failed keeps saying so.
func takeRows(c checksCopy, checks *[]CheckRun, truncated *bool, lastError *string, failed bool) {
	*checks, *truncated = slices.Clone(c.runs), c.truncated
	if !failed {
		*lastError = c.err
	}
}
