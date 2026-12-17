package gh

import (
	"slices"
	"sync"
	"time"
)

// detailCacheMax bounds the in-memory PullRequestDetail values; the least recently read go
// first.
const detailCacheMax = 64

type detailEntry struct {
	// d.PullRequest is the pull request as it was fetched; get gives it as its record has it,
	// but with the head that the checks are of (records.show).
	d PullRequestDetail
	copyState
	used uint64
}

// detailCache is the bounded in-memory PullRequestDetail cache for Store.PullRequest, so
// that repeated calls read and decode no SQLite row.
type detailCache struct {
	mu      sync.Mutex
	m       map[fullKey]*detailEntry
	used    uint64
	records *records
	rows    *checksCache
}

// get returns k's detail and how it stands to what polls have told since.
func (c *detailCache) get(k fullKey) (d PullRequestDetail, st copyState, ok bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	e, ok := c.m[k]
	if !ok {
		return PullRequestDetail{}, copyState{}, false
	}
	c.used++
	e.used = c.used
	d, st = clonePullRequestDetail(e.d), e.copyState
	if _, ofHead := c.records.show(k, &d.PullRequest); !ofHead {
		st.stale = true
	}
	// The check runs of its head as a later request read them (pr_check_rows.go).
	if rows, ok := c.rows.newer(k, d.PullRequest.HeadSHA, e.seq); ok {
		takeRows(rows, &d.Checks, &d.ChecksTruncated, &d.LastError, false)
	}
	return d, st, true
}

// land stores d, the answer to the request seq, unless the one held is the answer to a
// later request. current says that nothing newer is known.
func (c *detailCache) land(k fullKey, d PullRequestDetail, seq uint64) (o observed, current bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	o = c.records.observe(k, readAnswer(d.PullRequest, seq, d.FetchedAt))
	if old, ok := c.m[k]; ok && old.seq > seq {
		return o, false
	}
	c.putLocked(k, d, landed(seq, o))
	return o, o.worth == copyCurrent
}

// adopt stores d, loaded from SQLite, and reports whether nothing moved since it was
// fetched.
func (c *detailCache) adopt(k fullKey, d PullRequestDetail) (o observed, current bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	o = c.records.observe(k, rowAnswer(d.PullRequest, d.FetchedAt))
	moved := c.records.movedSince(k, d.PullRequest, d.FetchedAt)
	c.putLocked(k, d, copyState{stale: moved})
	return o, !moved
}

func (c *detailCache) putLocked(k fullKey, d PullRequestDetail, st copyState) {
	if c.m == nil {
		c.m = map[fullKey]*detailEntry{}
	}
	c.used++
	c.m[k] = &detailEntry{d: clonePullRequestDetail(d), copyState: st, used: c.used}
	for len(c.m) > detailCacheMax {
		var oldest fullKey
		first := true
		for key, e := range c.m {
			if key != k && (first || e.used < c.m[oldest].used) {
				oldest, first = key, false
			}
		}
		delete(c.m, oldest)
	}
}

// follow compares every detail with what a poll told, by node id.
func (c *detailCache) follow(told map[string]observed, now time.Time) {
	c.mu.Lock()
	defer c.mu.Unlock()
	for _, e := range c.m {
		if o, ok := told[e.d.PullRequest.ID]; ok {
			e.follow(e.d.PullRequest, o, now)
		}
	}
}

// markStale has k's detail read again: this store changed the pull request.
func (c *detailCache) markStale(k fullKey) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if e, ok := c.m[k]; ok {
		e.stale = true
	}
}

func clonePullRequestDetail(d PullRequestDetail) PullRequestDetail {
	d.Checks = slices.Clone(d.Checks)
	d.PullRequest.LatestReviews = slices.Clone(d.PullRequest.LatestReviews)
	d.PullRequest.ReviewRequests = slices.Clone(d.PullRequest.ReviewRequests)
	return d
}
