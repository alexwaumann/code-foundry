package gh

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"sync"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
)

// The pull request detail panel's data (GetPullRequestDetail). One GraphQL request
// (pull_request_full.graphql) per fetch, plus Checks pages only beyond 100 checks.
//
// The fields that a pull request has in every list too (FullPullRequest.PullRequest) are
// its record's (pr_record.go), whatever the age of the rest. The rest is cached:
//
// Cache rules (docs/notes/gh-pr-detail.md, docs/notes/gh-detail-cache-confirm.md,
// docs/notes/pr-detail-stale-first.md): an entry is current until a poll saw the pull
// request's fingerprint move (updatedAt, state, head, check rollup) or it is too old.
// The poll marks a moved entry stale and publishes PullRequestDetailUpdated, so an open
// panel re-reads. Too old is past the poll interval (closedDetailTTL for merged and
// closed pull requests), unless a recent poll confirmed the entry: it saw the
// fingerprint unchanged (fullEntry.serves). Only pull requests the poll covers
// (dashboards, watched branches) are ever confirmed.
//
// A read never waits for GitHub while any copy exists (FullPullRequest): a copy that is
// not current comes back at once marked Refreshing, one fetch is queued behind the jobs
// someone waits for, and PullRequestDetailUpdated tells clients when it lands, changed
// or not, so they re-read. What waits: a read with nothing cached, a refresh, the read
// right after this store's own write, and a decision (currentFull).
//
// Entries live in memory (fullCacheMax) and in gh_activity ("pr_detail:<slug>#<n>"),
// which serves as the copy to show until a fetch lands, also after a restart. A row
// read back from SQLite starts stale: polls that ran while it was not in memory
// (evicted, or the daemon was down) could not mark it.

// fullCacheMax bounds the in-memory entries; the least recently fetched go first.
const fullCacheMax = 64

// closedDetailTTL replaces the poll interval as the age limit of a merged or closed
// pull request's detail (or the poll interval, when that is longer): little changes on
// it after it closes, and a panel left open on one re-read it every interval.
const closedDetailTTL = 10 * time.Minute

// fullRetryAfter is how long after a failed fetch reads serve the copy without trying
// again: the failure's own event brings a re-read at once, and that must not fetch.
const fullRetryAfter = 30 * time.Second

// confirmedMaxAge bounds how long confirmations keep an entry: some changes do not move
// the fingerprint (the base branch moving changes mergeStateStatus, a thread resolved),
// so even a confirmed entry is refetched once it is this old.
const confirmedMaxAge = 10 * time.Minute

// writeMemoTTL is how long a revert's or a merge's outcome (or a review's or comment's,
// for the same text) answers repeated calls for the same pull request instead of
// sending the mutation again.
const writeMemoTTL = 2 * time.Minute

type fullKey struct {
	slug   string
	number int
}

func (k fullKey) String() string { return fmt.Sprintf("%s#%d", k.slug, k.number) }

func fullKeyOf(slug string, number int) (fullKey, error) {
	key, err := NormalizeSlug(slug)
	if err != nil {
		return fullKey{}, err
	}
	if number <= 0 {
		return fullKey{}, fmt.Errorf("%w: pull request number %d", ErrInvalidArgument, number)
	}
	return fullKey{key, number}, nil
}

type fullEntry struct {
	// d.PullRequest is the pull request as it was fetched, with this store's writes since.
	// That is what SQLite gets and what a poll's fingerprint is compared with. An entry that
	// leaves the cache (entry, land) has it as its record has it now, but with the head that
	// d is of (shown).
	d FullPullRequest
	copyState
	// checksAt is when a checks-only refresh last landed on d (fetchChecksOnly); zero
	// when none has since d was fetched whole. d.FetchedAt stays the whole fetch's time:
	// the checks are newer than the rest of d, which ages as fetched.
	checksAt time.Time
	// rowsSeq is the request that d.Checks came with: the shared rows replace them when a
	// later one read them (pr_check_rows.go).
	rowsSeq uint64
	// written: this store's own write changed the pull request, so d is known wrong, not
	// just old. Reads wait for the fetch (read your writes); a failed fetch clears it.
	written bool
	// failure is why the last fetch since d failed, at failedAt; nil if none did.
	failure  error
	failedAt time.Time
}

// serves reports whether e may be served at now as current: it is not stale, and it is
// younger than its age limit (the configured poll interval; closedDetailTTL once merged
// or closed) or a poll confirmed it within confirmWindow of the poll's real cadence
// (pollCadence), up to confirmedMaxAge.
func (e fullEntry) serves(now time.Time, pollInterval, cadence time.Duration) bool {
	if e.stale || e.checksStale {
		return false
	}
	age := now.Sub(e.d.FetchedAt)
	limit := pollInterval
	if st := e.d.PullRequest.State; st == PullRequestMerged || st == PullRequestClosed {
		limit = max(limit, closedDetailTTL)
	}
	if age < limit {
		return true
	}
	return !e.confirmed.IsZero() && now.Sub(e.confirmed) < confirmWindow(cadence) && age < confirmedMaxAge
}

// confirmWindow is how long a poll's confirmation holds at a poll cadence: one interval
// plus half of one, because the next poll is scheduled an interval after the previous
// one ended and confirms only once its fingerprint request returns (seconds later).
func confirmWindow(cadence time.Duration) time.Duration {
	return cadence + cadence/2
}

// confirmable reports whether a poll that saw p's fingerprint unchanged vouches for all of
// its detail. It does not for an open pull request whose mergeability GitHub is still
// computing: the result lands without moving updatedAt, so it waits for the age rule.
func confirmable(p PullRequest) bool {
	return p.State != PullRequestOpen || !unresolved(p)
}

// writeMemo is a mutation's outcome for writeMemoTTL: its result (the pull request a
// revert opened, a merge) or, when GitHub did not answer (err), that it may have run.
type writeMemo[T any] struct {
	res T
	err error
	at  time.Time
}

// writeMemos holds the recent outcomes of one kind of mutation, keyed by K (the pull
// request, or the pull request and what was written). The zero value is ready to use.
type writeMemos[K comparable, T any] struct {
	mu sync.Mutex
	m  map[K]writeMemo[T]
}

// recent returns the outcome for k within writeMemoTTL of now.
func (w *writeMemos[K, T]) recent(k K, now time.Time) (writeMemo[T], bool) {
	w.mu.Lock()
	defer w.mu.Unlock()
	m, ok := w.m[k]
	if !ok || now.Sub(m.at) > writeMemoTTL {
		return writeMemo[T]{}, false
	}
	return m, true
}

// remember records k's outcome and drops the expired ones.
func (w *writeMemos[K, T]) remember(k K, m writeMemo[T]) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.m == nil {
		w.m = map[K]writeMemo[T]{}
	}
	for key, old := range w.m {
		if m.at.Sub(old.at) > writeMemoTTL {
			delete(w.m, key)
		}
	}
	w.m[k] = m
}

// fullCache is the in-memory detail cache.
type fullCache struct {
	mu      sync.Mutex
	m       map[fullKey]*fullEntry
	records *records
	rows    *checksCache
	// writes are what this store changed of a detail that only the detail has, the first write
	// first: a fetch from before one lands after it all the same (land).
	writes map[fullKey][]detailWrite
	// reverts and merges answer repeats of a recent revert or merge (pr_actions.go,
	// pr_merge.go); mergeLocks runs one merge, state change or description edit of a pull
	// request at a time. reviews and comments answer an identical review or comment sent
	// again soon (pr_review.go).
	reverts    writeMemos[fullKey, RevertResult]
	merges     writeMemos[fullKey, mergeMemo]
	mergeLocks keyLocks
	reviews    writeMemos[writeKey, SubmittedReview]
	comments   writeMemos[writeKey, PostedComment]
}

// shown is e with its pull request as it is now, and with the check runs of its head as a later
// request read them, if one did. When the pull request has another head, e keeps the one it is
// of and is stale, whoever saw the push (records.show). c.mu is held.
func (c *fullCache) shown(k fullKey, e *fullEntry) fullEntry {
	out, ofHead := *e, false
	if out.d.Now, ofHead = c.records.show(k, &out.d.PullRequest); !ofHead {
		out.stale, out.checksStale = true, false
	}
	if rows, ok := c.rows.newer(k, out.d.PullRequest.HeadSHA, out.rowsSeq); ok {
		takeRows(rows, &out.d.Checks, &out.d.ChecksTruncated, &out.d.LastError, out.d.FetchFailed)
		out.rowsSeq = rows.seq
	}
	return out
}

// entry returns a copy of k's entry.
func (c *fullCache) entry(k fullKey) (fullEntry, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	e, ok := c.m[k]
	if !ok {
		return fullEntry{}, false
	}
	return c.shown(k, e), true
}

// landing is what came of a fetch of a detail that landed.
type landing struct {
	// cur is the entry cached afterwards, prev the one before (had: there was one).
	cur, prev fullEntry
	had       bool
	observed  observed
	// row is cur as SQLite gets it.
	row FullPullRequest
}

// land stores d, the answer to the request seq. It is fresh unless GitHub has told
// something newer (record.take): then it lands as stale, or only its checks do. It never
// replaces the answer to a later request, nor, when it is old, a copy with a later
// updatedAt.
func (c *fullCache) land(k fullKey, d FullPullRequest, seq uint64) landing {
	c.mu.Lock()
	defer c.mu.Unlock()
	old, had := c.m[k]
	l := landing{had: had}
	if had {
		l.prev = c.shown(k, old)
	}
	l.observed = c.records.observe(k, readAnswer(d.PullRequest, seq, d.FetchedAt))
	overlapped := c.rewrite(k, &d, seq)
	next := old
	if !had || old.seq <= seq &&
		(l.observed.worth != copyOld || !old.d.PullRequest.UpdatedAt.After(d.PullRequest.UpdatedAt)) {
		next = &fullEntry{d: d, copyState: landed(seq, l.observed), rowsSeq: seq}
		next.stale = next.stale || overlapped
		c.putLocked(k, next)
	}
	l.cur, l.row = c.shown(k, next), next.d
	return l
}

// landChecks lays a checks-only refresh, sent at seq for the head of base (the entry it
// started from), onto k's entry as it is now: a full fetch may have landed meanwhile.
// Only the checks change. The rest keeps its fetch time (FetchedAt), its confirmation and
// its request sequence, so the refresh never makes it look fresher than it is and a full
// fetch sent before this one still lands over it. The refresh is dropped when the entry is
// on another head or came from a fetch sent after it. The checks stay marked as old when a
// request that overlapped with it, a full read on the read lane, told other ones.
func (c *fullCache) landChecks(k fullKey, base fullEntry, rollup CheckRollup, seq uint64, now time.Time, apply func(*FullPullRequest)) landing {
	c.mu.Lock()
	defer c.mu.Unlock()
	old, had := c.m[k]
	l := landing{had: had}
	if !had {
		old = &base // evicted meanwhile
	} else {
		l.prev = c.shown(k, old)
	}
	head := base.d.PullRequest.HeadSHA
	if had && (old.seq > seq || old.d.PullRequest.HeadSHA != head) {
		l.cur, l.row = l.prev, old.d
		return l
	}
	own, has := old.d.PullRequest, fields(0)
	if rollup != (CheckRollup{}) {
		own.Checks, has = rollup, hasChecks
	}
	l.observed = c.records.observe(k, answer{pr: own, has: has, seq: seq, at: now})
	next := *old
	next.d.PullRequest = own
	apply(&next.d)
	next.checksAt, next.rowsSeq, next.failure, next.failedAt = now, seq, nil, time.Time{}
	next.checksStale = l.observed.worth != copyCurrent
	if !had && l.observed.pr.UpdatedAt.After(own.UpdatedAt) {
		next.stale = true // it moved, and the entry was not there to be marked
	}
	c.putLocked(k, &next)
	l.cur, l.row = c.shown(k, &next), next.d
	return l
}

// putLocked stores e, evicting the least recently fetched beyond fullCacheMax. c.mu is
// held.
func (c *fullCache) putLocked(k fullKey, e *fullEntry) {
	if c.m == nil {
		c.m = map[fullKey]*fullEntry{}
	}
	c.m[k] = e
	for len(c.m) > fullCacheMax {
		var oldest fullKey
		first := true
		for key, e := range c.m {
			if key != k && (first || e.d.FetchedAt.Before(c.m[oldest].d.FetchedAt)) {
				oldest, first = key, false
			}
		}
		delete(c.m, oldest)
	}
}

// adopt stores d, loaded from SQLite, unless an entry exists, and returns the entry cached
// afterwards. It is stale, as the polls that ran while it was not in memory could not mark
// it, unless one of this run vouches for it.
func (c *fullCache) adopt(k fullKey, d FullPullRequest) (fullEntry, observed) {
	c.mu.Lock()
	defer c.mu.Unlock()
	o := c.records.observe(k, rowAnswer(d.PullRequest, d.FetchedAt))
	e, ok := c.m[k]
	if !ok {
		c.rewrite(k, &d, 0)
		polledAt, ok := c.records.vouches(k, d.PullRequest, d.FetchedAt)
		e = &fullEntry{d: d, copyState: copyState{stale: !ok || !confirmable(o.pr), confirmed: polledAt}}
		c.putLocked(k, e)
	}
	return c.shown(k, e), o
}

// markWritten marks k stale and known wrong: reads wait for the next fetch.
func (c *fullCache) markWritten(k fullKey) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if e, ok := c.m[k]; ok {
		e.stale, e.written = true, true
	}
}

// detailWrite is a write as it changed a detail (confirmed.detail).
type detailWrite struct {
	change func(*FullPullRequest)
	// updatedAt is the pull request's after the write, zero when GitHub did not say; sent is
	// the last request sent by then.
	updatedAt time.Time
	sent      uint64
	at        time.Time
}

// patch makes the change of a write in k's cached detail, p being the pull request after it,
// and keeps it for fetches from before it that land later. The entry keeps its staleness,
// confirmation, failure and FetchedAt, only written is cleared, so that clients get this copy
// at once and one that is old still surfaces Refreshing and is fetched again. Its own
// updatedAt, head and checks stay those of its fetch: the next poll then catches an edit from
// before the write. It returns the row for SQLite, and false when k is not cached.
func (c *fullCache) patch(k fullKey, p PullRequest, w detailWrite) (row FullPullRequest, ok bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.writes == nil {
		c.writes = map[fullKey][]detailWrite{}
	}
	for key, ws := range c.writes {
		if w.at.Sub(ws[len(ws)-1].at) >= mergeMarkTTL {
			delete(c.writes, key)
		}
	}
	c.writes[k] = append(slices.Clone(c.writes[k]), w)
	e, ok := c.m[k]
	if !ok {
		return FullPullRequest{}, false
	}
	next := *e
	next.d.wrote(p, w.change)
	next.written = false
	c.m[k] = &next
	return next.d, true
}

// wrote puts a write into d: p is the pull request after it.
func (d *FullPullRequest) wrote(p PullRequest, change func(*FullPullRequest)) {
	own := d.PullRequest
	d.PullRequest = p
	if p.HeadSHA != own.HeadSHA {
		d.PullRequest.keepCommit(own)
	}
	d.PullRequest.UpdatedAt, d.PullRequest.Checks = own.UpdatedAt, own.Checks
	if change != nil {
		change(d)
	}
}

// rewrite makes the changes again of the writes that d, the answer to the request seq, is
// from before. overlapped: GitHub may have answered either side of one, so d is not to be
// trusted for what else changed then. c.mu is held.
func (c *fullCache) rewrite(k fullKey, d *FullPullRequest, seq uint64) (overlapped bool) {
	u := d.PullRequest.UpdatedAt
	for _, w := range c.writes[k] {
		since := seq > w.sent
		after := since && w.updatedAt.IsZero() || u.After(w.updatedAt) && !w.updatedAt.IsZero() || since && u.Equal(w.updatedAt)
		if after || d.FetchedAt.Sub(w.at) >= mergeMarkTTL {
			continue
		}
		p, _ := c.records.get(k)
		d.wrote(p, w.change)
		overlapped = overlapped || !since
	}
	return overlapped
}

// fail records that a fetch of k failed at now; it reports whether that is news: the
// entry exists and its last fetch had not failed.
func (c *fullCache) fail(k fullKey, err error, now time.Time) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	e, ok := c.m[k]
	if !ok {
		return false
	}
	news := e.failure == nil
	e.failure, e.failedAt, e.written = err, now, false
	return news
}

// follow compares every entry with what a poll told, by node id, and returns those that
// became older by it (copyState.follow): stale says whether more than the checks did.
func (c *fullCache) follow(told map[string]observed, now time.Time) (moved map[fullKey]bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	moved = map[fullKey]bool{}
	for k, e := range c.m {
		if o, ok := told[e.d.PullRequest.ID]; ok && e.follow(e.d.PullRequest, o, now) {
			moved[k] = e.stale
		}
	}
	return moved
}

// showing returns the entries of the pull requests ids.
func (c *fullCache) showing(ids map[string]bool) []fullKey {
	c.mu.Lock()
	defer c.mu.Unlock()
	var out []fullKey
	for k, e := range c.m {
		if ids[e.d.PullRequest.ID] {
			out = append(out, k)
		}
	}
	return out
}

// pendingCheckCountsOnly reports whether f differs from p solely in its check counts
// while checks remain PENDING with no new failure. The counts are the record's, so only the
// check runs need a refresh and not the whole FullPullRequest while CI ticks; once CI
// settles or a check fails (or any non-check field moves), the detail goes stale and
// refetches so check-run rows stay accurate.
func pendingCheckCountsOnly(p PullRequest, f prFingerprint) bool {
	if !p.UpdatedAt.Equal(f.UpdatedAt) || p.State != f.State || p.HeadSHA != f.HeadSHA {
		return false
	}
	if !f.HasChecks || p.Checks == f.Checks {
		return false
	}
	return p.Checks.State == RollupPending &&
		f.Checks.State == RollupPending &&
		f.Checks.Pending > 0 &&
		f.Checks.Failed == p.Checks.Failed
}

// fingerprintMoved reports whether the poll's fingerprint of a pull request differs
// from what a detail fetched earlier recorded.
func fingerprintMoved(p PullRequest, f prFingerprint) bool {
	switch {
	case !p.UpdatedAt.Equal(f.UpdatedAt), p.State != f.State, p.HeadSHA != f.HeadSHA:
		return true
	case f.HasChecks && p.Checks != f.Checks:
		return true
	}
	return false
}

// FullPullRequest implements Service. It waits for GitHub only with nothing cached, for
// a refresh, and right after this store's own write; any other copy comes back at once
// (staleFirst). A decision reads currentFull instead.
func (s *Store) FullPullRequest(ctx context.Context, slug string, number int, refresh bool) (FullPullRequest, error) {
	k, err := fullKeyOf(slug, number)
	if err != nil {
		return FullPullRequest{}, err
	}
	e, ok := s.cachedFull(ctx, k)
	switch {
	case !ok, refresh, e.written:
		d, err := s.fetchOrCached(ctx, k, e, ok)
		if err != nil {
			return d, err
		}
		if refresh && !d.FetchFailed && (!ok || e.failure == nil && sameFull(e.d, d)) {
			// GitHub had nothing new, so the fetch has told nobody, but this copy is of now,
			// or the first one for who could not read any.
			s.publish(detailUpdated(k, true))
		}
		// GitHub may have answered before what a poll has told since. Nobody has heard of
		// that copy yet, so it says itself that a newer one is on its way.
		if cur, ok := s.full.entry(k); ok && !d.FetchFailed && !cur.written && (cur.stale || cur.checksStale) {
			d = s.staleFirst(k, cur)
		}
		s.touchHot(k, d.PullRequest, false)
		return d, nil
	case s.current(e):
		s.touchHot(k, e.d.PullRequest, false)
		return e.d, nil
	}
	d := s.staleFirst(k, e)
	s.touchHot(k, d.PullRequest, false)
	return d, nil
}

// currentFull returns k's detail for a decision (merge, revert, a state change): the
// cached copy only while it is current, else a fetch it waits for. A failed fetch still
// answers with the cached copy (FetchFailed): GitHub's own checks stand behind the
// mutation, and a caller that must be sure fetches with fetchFullJob.
func (s *Store) currentFull(ctx context.Context, k fullKey) (FullPullRequest, error) {
	e, ok := s.cachedFull(ctx, k)
	if ok && s.current(e) {
		return e.d, nil
	}
	return s.fetchOrCached(ctx, k, e, ok)
}

// current reports whether e needs no fetch now.
func (s *Store) current(e fullEntry) bool {
	cfg := s.config()
	return e.serves(s.opts.Now(), cfg.PollInterval, s.pollCadence(cfg))
}

// fetchOrCached fetches k and waits; if that fails, e (ok: there is one) answers with
// the error in LastError.
func (s *Store) fetchOrCached(ctx context.Context, k fullKey, e fullEntry, ok bool) (FullPullRequest, error) {
	d, err := s.fetchFullJob(ctx, k)
	if err != nil {
		if ok && ctx.Err() == nil {
			return failedCopy(e.d, err), nil
		}
		return FullPullRequest{}, err
	}
	return d, nil
}

// failedCopy is d served because fetching it failed with err.
func failedCopy(d FullPullRequest, err error) FullPullRequest {
	d.LastError, d.FetchFailed = err.Error(), true
	return d
}

// staleFirst answers a read of e, which is not current, without waiting: e's copy, with
// a fetch queued (Refreshing) unless the last one failed moments ago or the store is
// paused. A copy whose fetch failed says so (FetchFailed) until a fetch lands.
func (s *Store) staleFirst(k fullKey, e fullEntry) FullPullRequest {
	d := e.d
	if e.failure != nil {
		d = failedCopy(d, e.failure)
		if s.opts.Now().Sub(e.failedAt) < fullRetryAfter {
			return d
		}
	}
	if err := s.refreshFull(k); err != nil {
		return failedCopy(e.d, err)
	}
	d.Refreshing = true
	return d
}

// cachedFull returns the cached entry of k from memory or, failing that, SQLite.
// A row that a live poll has already found unchanged since it was fetched is fresh, so no
// redundant GraphQL fetch is triggered.
func (s *Store) cachedFull(ctx context.Context, k fullKey) (fullEntry, bool) {
	if e, ok := s.full.entry(k); ok {
		return e, true
	}
	e, ok, o := s.loadFull(ctx, k)
	s.show(k, o)
	return e, ok
}

// loadFull has k's detail in memory if SQLite has it, whether or not the caller is still
// there. It tells nobody: what the row added to the record is in what it returns.
func (s *Store) loadFull(ctx context.Context, k fullKey) (e fullEntry, ok bool, o observed) {
	if e, ok := s.full.entry(k); ok {
		return e, true, observed{}
	}
	row, found, err := loadActivityRow[FullPullRequest](context.WithoutCancel(ctx), s.cache, activityFull+k.String())
	if err != nil {
		s.log.Warn("gh cache read failed", "err", err)
	}
	if !found {
		return fullEntry{}, false, observed{}
	}
	e, o = s.full.adopt(k, row)
	return e, true, o
}

// fullJobID identifies k's fetch: a read that waits and a background refresh coalesce.
func fullJobID(k fullKey) string { return "full|" + k.String() }

// fetchFullJob fetches k on the worker and waits; it returns GitHub's error, if any.
func (s *Store) fetchFullJob(ctx context.Context, k fullKey) (FullPullRequest, error) {
	submitted := s.opts.Now()
	return submitRead(ctx, s, fullJobID(k), func(ctx context.Context) (FullPullRequest, error) {
		return s.runFullFetch(ctx, k, submitted, false, true)
	})
}

// refreshFull queues k's fetch with nobody waiting for it; while the store is paused it
// queues nothing and returns why. PullRequestDetailUpdated reports the end.
func (s *Store) refreshFull(k fullKey) error {
	submitted := s.opts.Now()
	return s.submitBackground(&job{kind: jobFunc, id: fullJobID(k), read: true, run: func(ctx context.Context) (any, error) {
		return s.runFullFetch(ctx, k, submitted, true, false)
	}})
}

// runFullFetch is a detail fetch on the worker, asked for at submitted. Jobs with the
// same id coalesce only while queued, so a job that finds a fetch ended since it was
// submitted (one that was already running) takes that fetch's outcome instead of
// sending another request. background: a read was answered Refreshing and waits for the
// event, which goes out however this ends. forceFull forces PullRequestFull even when
// only checksStale is set (explicit refresh or post-write read).
func (s *Store) runFullFetch(ctx context.Context, k fullKey, submitted time.Time, background, forceFull bool) (FullPullRequest, error) {
	// A read someone waits for wants the whole detail, also when it joined a queued
	// background refresh and runs that one's func (enqueueLocked): on the read lane only
	// such reads run, and on the worker forUser says the job has waiters.
	forceFull = forceFull || isReadLane(ctx) || s.forUser
	e, hasEntry := s.full.entry(k)
	if hasEntry {
		// A checks-only refresh since counts for a background job, while the entry it
		// left is current; a forced job wants a whole fetch since.
		checked := !forceFull && e.checksAt.After(submitted) && s.current(e)
		fetched := !e.stale && !e.checksStale && (e.d.FetchedAt.After(submitted) || checked)
		failed := e.failure != nil && e.failedAt.After(submitted)
		if fetched || failed {
			if background {
				publish(s, PullRequestDetailUpdated{Slug: k.slug, Number: k.number, Unchanged: true})
			}
			if failed {
				return FullPullRequest{}, e.failure
			}
			return e.d, nil
		}
	}
	start := s.opts.Now()
	var (
		d     FullPullRequest
		err   error
		query = queryPullRequestFull
	)
	// Checks only while the rest of the entry is still current: a checks refresh keeps
	// its age, so one past it is fetched whole even when the checks also moved.
	rest := e
	rest.checksStale = false
	if !forceFull && hasEntry && e.checksStale && !e.stale && !e.written && e.d.PullRequest.HeadSHA != "" && s.current(rest) {
		query = queryChecks
		d, err = s.fetchChecksOnly(ctx, k, e, background)
		if errors.Is(err, ErrNotFound) || errors.Is(err, errChecksMovedMerge) {
			// The commit may have been force-pushed away, or CI settled or failed, which
			// moves the merge state only a full fetch reads: fetch the whole detail.
			query = queryPullRequestFull
			d, err = s.fetchFull(ctx, k, background)
		}
	} else {
		d, err = s.fetchFull(ctx, k, background)
	}
	end := s.opts.Now()
	attrs := []any{"pr", k.String(), "query", query, "queue_wait", start.Sub(submitted).Round(time.Millisecond).String(),
		"fetch", end.Sub(start).Round(time.Millisecond).String(), "background", background}
	if err != nil {
		attrs = append(attrs, "err", err)
	}
	s.log.Info("gh pull request detail fetch", attrs...)
	if err != nil && ctx.Err() == nil {
		if s.full.fail(k, err, end) || background {
			publish(s, PullRequestDetailUpdated{Slug: k.slug, Number: k.number, Unchanged: true})
		}
	}
	return d, err
}

// errChecksMovedMerge: a checks-only refresh found the rollup moved in a way that can
// move the merge state (checksMoveMerge); runFullFetch fetches the whole detail instead.
var errChecksMovedMerge = errors.New("gh: checks moved past pending")

// checksMoveMerge reports whether a check rollup going from was to now can move the
// pull request's mergeable / mergeStateStatus (BLOCKED -> CLEAN once CI settles), which
// only the full detail reads and no fingerprint covers: the rollup left its state (left
// PENDING, settled) or a check failed. A refresh with no rollup keeps was.
func checksMoveMerge(was, now CheckRollup) bool {
	if now.Total == 0 && now.State == "" {
		return false
	}
	return now.State != was.State || now.Failed != was.Failed
}

// fetchChecksOnly refreshes only the commit's check-run rows (checks.graphql) for a
// checksStale entry, keeping the panel's Checks list up to date without refetching the
// full pull_request_full document (comments, commits, reviews, review threads). It
// lands on the entry as it is by then (landChecks), keeping the rest of the detail's age.
// When CI settled or a check failed it stores nothing and returns errChecksMovedMerge.
func (s *Store) fetchChecksOnly(ctx context.Context, k fullKey, base fullEntry, announce bool) (FullPullRequest, error) {
	owner, name := splitSlug(k.slug)
	head := base.d.PullRequest.HeadSHA
	data, fetchSeq, _, err := s.callMeta(ctx, queryChecks, map[string]any{"owner": owner, "name": name, "ref": head, "after": nil})
	if err != nil {
		return FullPullRequest{}, err
	}
	page, err := decodeChecks(data)
	if err != nil {
		return FullPullRequest{}, err
	}
	if page.SHA != head {
		return FullPullRequest{}, fmt.Errorf("checks are on commit %s, want %s", page.SHA, head)
	}
	if checksMoveMerge(base.d.PullRequest.Checks, page.Rollup) {
		return FullPullRequest{}, errChecksMovedMerge
	}
	lastError := ""
	runs, truncated, err := s.restOfChecks(ctx, k.slug, page)
	if err != nil {
		s.log.Warn("gh pull request detail checks page failed", "pr", k.String(), "err", err)
		lastError = err.Error()
	}
	sortRuns(runs)
	now := s.opts.Now()
	l := s.full.landChecks(k, base, page.Rollup, fetchSeq, now, func(d *FullPullRequest) {
		d.LastError, d.FetchFailed = lastError, false
		d.Checks = runs
		d.ChecksTruncated = truncated
	})
	_, rows := s.landRows(k, checksCopy{head: page.SHA, rollup: page.Rollup, runs: runs, truncated: truncated, err: lastError, at: now, seq: fetchSeq}, true)
	return s.fullLanded(ctx, k, l, announce, rows...), nil
}

// fullLanded does what follows a fetch that landed in the cache: telling whoever else shows
// the pull request, SQLite, and PullRequestDetailUpdated: when the detail changed, when the first one
// has something else than is shown of the pull request (a plugin's checks go by this event),
// when the fetch ends a failure clients were told about, or always with announce. It returns
// the detail.
func (s *Store) fullLanded(ctx context.Context, k fullKey, l landing, announce bool, more ...bus.Event) FullPullRequest {
	d := l.cur.d
	if d.PullRequest.State != PullRequestOpen {
		s.hot.drop(k)
	}
	o := l.observed
	var detail []bus.Event
	switch {
	case l.had && !sameFull(l.prev.d, d), !l.had && o.changed && !o.first:
		detail = append(detail, detailUpdated(k, false))
	case announce || l.prev.failure != nil:
		detail = append(detail, detailUpdated(k, true))
	}
	// It can be read since it landed, so who shows it is told before the write to SQLite.
	s.show(k, o, append(detail, more...)...)
	if err := s.cache.saveActivity(ctx, activityFull+k.String(), l.row.FetchedAt, l.row); err != nil {
		s.log.Warn("gh cache write failed", "err", err)
	}
	return d
}

// fetchFull runs on the worker or read lane: the detail request, more check pages when
// there are over 100 checks, then the cache and the events (fullLanded). A failed checks
// page keeps the checks fetched so far: ChecksTruncated and LastError say so.
func (s *Store) fetchFull(ctx context.Context, k fullKey, announce bool) (FullPullRequest, error) {
	owner, name := splitSlug(k.slug)
	data, fetchSeq, _, err := s.callMeta(ctx, queryPullRequestFull, map[string]any{"owner": owner, "name": name, "number": k.number})
	if err != nil && !isPartial(err) {
		return FullPullRequest{}, err
	}
	partialErr := err
	d, page, err := decodeFullPullRequest(data)
	switch {
	case err != nil && partialErr != nil:
		// A missing pull request is a NOT_FOUND part next to a null pullRequest: report
		// GitHub's message, not the decoder's.
		var pe *PartialError
		if errors.As(partialErr, &pe) {
			return FullPullRequest{}, pe.Unwrap()
		}
		return FullPullRequest{}, partialErr
	case err != nil:
		return FullPullRequest{}, err
	case partialErr != nil:
		s.log.Warn("gh pull request detail has partial errors", "pr", k.String(), "err", partialErr)
	}
	runs, truncated, err := s.restOfChecks(ctx, k.slug, page)
	if err != nil {
		s.log.Warn("gh pull request detail checks page failed", "pr", k.String(), "err", err)
		d.LastError = err.Error()
	}
	sortRuns(runs)
	d.Checks = runs
	d.ChecksTruncated = truncated
	d.FetchedAt = s.opts.Now()
	l := s.full.land(k, d, fetchSeq)
	_, rows := s.landRows(k, checksCopy{head: d.PullRequest.HeadSHA, rollup: page.Rollup, runs: runs, truncated: truncated, err: d.LastError, at: d.FetchedAt, seq: fetchSeq}, true)
	return s.fullLanded(ctx, k, l, announce, rows...), nil
}

// learn puts what a poll told into the records and returns the node ids of the pull requests
// that changed. refused are those of which it told something older than the record has
// (polledRows). Cached details of what moved go stale, or only their checks do; the others are
// confirmed. Clients hear at once of those that are older now or show something else, in the
// lists too, though it takes the rest of the poll to know which ones are in them.
func (s *Store) learn(answers []answer) (changed, refused map[string]bool) {
	now := s.opts.Now()
	told := make(map[string]observed, len(answers))
	said := make(map[string]time.Time, len(answers))
	changed, refused = map[string]bool{}, map[string]bool{}
	for _, a := range answers {
		o := s.records.observe(fullKey{}, a)
		told[a.pr.ID], said[a.pr.ID] = o, a.pr.UpdatedAt
		if o.changed {
			changed[a.pr.ID] = true
		}
		if o.refused {
			refused[a.pr.ID] = true
		}
	}
	s.prDetails.follow(told, now)
	moved := s.full.follow(told, now)
	for k, stale := range moved {
		if !stale {
			continue
		}
		var at time.Time // unknown: the reviewers are read again
		if e, ok := s.full.entry(k); ok {
			at = said[e.d.PullRequest.ID]
		}
		s.reviewers.moved(k, at)
	}
	for _, k := range s.full.showing(changed) {
		delete(moved, k) // everywhere has it
	}
	events := s.everywhere(changed, fullKey{})
	for k := range moved {
		events = append(events, detailUpdated(k, false))
	}
	s.publish(events...)
	for _, o := range told {
		if o.merged {
			s.announceMerged(o.pr, false)
		}
	}
	return changed, refused
}

// invalidateFull marks a cached detail wrong after a change the store made and tells
// clients to re-read; that read waits for the fetch, so it shows the change. It does so too
// when the detail is in SQLite only.
func (s *Store) invalidateFull(ctx context.Context, k fullKey) {
	_, _, o := s.loadFull(ctx, k)
	s.records.wroteTo(k)
	s.full.markWritten(k)
	s.prDetails.markStale(k)
	s.touchHotMutated(k)
	s.reviewers.invalidatePR(k)
	s.show(k, o, detailUpdated(k, false))
}

// submitFunc queues run as an on-demand job (coalescing with a queued job of the same
// id) and returns its result.
func submitFunc[T any](ctx context.Context, s *Store, id string, run func(context.Context) (T, error)) (T, error) {
	return submitJob(ctx, s, id, false, run)
}

// submitRead is submitFunc for a read: nobody left waiting takes it off the queue.
func submitRead[T any](ctx context.Context, s *Store, id string, run func(context.Context) (T, error)) (T, error) {
	return submitJob(ctx, s, id, true, run)
}

func submitJob[T any](ctx context.Context, s *Store, id string, read bool, run func(context.Context) (T, error)) (T, error) {
	var zero T
	res := s.submit(ctx, &job{kind: jobFunc, id: id, read: read, run: func(ctx context.Context) (any, error) { return run(ctx) }})
	if res.err != nil {
		return zero, res.err
	}
	v, ok := res.value.(T)
	if !ok {
		return zero, fmt.Errorf("gh: job %s returned %T", id, res.value)
	}
	return v, nil
}
