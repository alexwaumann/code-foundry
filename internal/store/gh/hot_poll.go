package gh

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"sync"
	"time"
)

// Foreground fast-poll loop for actively viewed hot open pull requests
// (docs/notes/perf-gh-hot-pr-fast-poll.md).
//
// While the GUI is in PresenceForeground, a pull request opened in the detail panel
// (FullPullRequest) or written to (confirm, invalidateFull) holds a bounded hot
// lease (DefaultHotLease). If its cached detail is open and actively changing or waiting
// on GitHub computation (pending check rollup, UNKNOWN mergeability/merge state, another
// pull request merged into its base (pr_base_moved.go), or
// within DefaultHotMutateWindow of a local mutation), the primary worker sends one cheap
// PullRequestHot (nodes(ids:), cost 1) query every HotPollInterval (default 15 s) for up
// to maxHotPRs pull requests.
//
// The lease says someone is looking; it does not keep a pull request hot on its own. A
// leased pull request is polled only while something changed within DefaultHotQuiet: a
// hot poll saw its state move, a read returned a different state than the read before,
// it was mutated here, or its lease is new (opened afresh after the last one lapsed).
// The GUI re-reads an open panel every 60 s, which renews the lease but, unchanged,
// does not restart the quiet window, so a check that never reports stops costing hot
// polls after DefaultHotQuiet and is left to the regular poll.
//
// When more than maxHotPRs are eligible they take turns, those first that a fast poll asked
// for longest ago: the ones with an open detail among themselves, and the ones that somebody
// only follows in what those leave, at least hotFollowedPlaces.
//
// Invariants:
//   - Zero wasted polls: when no pull request is eligible, or presence != PresenceForeground,
//     no hot poll is scheduled or sent.
//   - Anti-duplication: skipped when a regular poll is due within min(HotPollInterval/3, 3s),
//     and reset to now + HotPollInterval whenever a regular poll finishes.
//   - Primary-worker scheduled job: s.scheduled = true so yield.go lets user-waited clicks
//     ahead of it and read_lane.go lets user-waited reads overlap with it; never runs on the
//     read lane and never spends gapAllowance tokens.
//   - Lock order: hotPRs.mu, fullCache.mu, and Store.mu are never nested in each other.

const (
	// maxHotPRs caps how many pull request node IDs one PullRequestHot batch carries.
	maxHotPRs = 8
	// hotFollowedPlaces are those of maxHotPRs that open details do not take from the pull
	// requests that are only followed.
	hotFollowedPlaces = 2
	// hotLeaseMax bounds the hot lease map: by the records, not by the fewer details. A pull
	// request that is only followed may have no detail, and one whose lease is dropped for
	// another's each time never has its turn.
	hotLeaseMax = recordsMax
	// hotSkipMax caps the anti-duplication window before an imminent full poll.
	hotSkipMax = 3 * time.Second
)

type hotLease struct {
	until     time.Time
	touchedAt time.Time
	mutatedAt time.Time
	// detailUntil and recordUntil are until, for who reads the detail and for who only follows
	// the record (Store.follow).
	detailUntil, recordUntil time.Time
	// quietSince is when the pull request last changed, was mutated, or was leased
	// afresh; it is polled only while now - quietSince < DefaultHotQuiet.
	quietSince time.Time
	// read is the state the last read of the detail returned, followed that of the last one of
	// the record; polled the state the last hot poll saw (seen once polledOK). Each is
	// compared only with its own previous value, so two
	// sources that disagree (the hot poll seeing UNKNOWN mergeability the cache keeps
	// resolved) cannot restart the window on every poll.
	read     hotState
	followed hotState
	polled   hotState
	polledOK bool
}

// hotState is what makes a hot pull request worth polling: its fingerprint plus the
// fields PullRequestHot adds.
type hotState struct {
	updatedAt  int64
	state      PullRequestState
	headSHA    string
	checks     CheckRollup
	draft      bool
	mergeable  Mergeable
	mergeState MergeStateStatus
}

func hotStateOf(p PullRequest) hotState {
	return hotState{
		updatedAt: p.UpdatedAt.UnixNano(), state: p.State, headSHA: p.HeadSHA, checks: p.Checks,
		draft: p.Draft, mergeable: p.Mergeable, mergeState: p.MergeStateStatus,
	}
}

func hotStateOfNode(n hotNode) hotState {
	return hotState{
		updatedAt: n.fp.UpdatedAt.UnixNano(), state: n.fp.State, headSHA: n.fp.HeadSHA, checks: n.fp.Checks,
		draft: n.Draft, mergeable: n.Mergeable, mergeState: n.MergeStateStatus,
	}
}

type hotLeasedKey struct {
	key   fullKey
	lease hotLease
}

type hotCandidate struct {
	key       fullKey
	id        string
	detail    bool   // somebody reads its detail
	asked     uint64 // record.fastAsked
	touchedAt time.Time
}

// hotPRs tracks the bounded set of recently viewed or mutated pull requests that may
// qualify for foreground fast-polling. The zero value is ready to use.
type hotPRs struct {
	mu sync.Mutex
	m  map[fullKey]hotLease
}

// touch renews k's hot lease at now. A new lease (none, or the last one lapsed), a
// mutation (mutatedAt is then stamped too), or a read (non-nil) returning a different
// state than the read before restarts the quiet window; a read returning the same state
// only renews the lease.
func (h *hotPRs) touch(k fullKey, now time.Time, mutated bool, read *hotState) {
	h.mu.Lock()
	defer h.mu.Unlock()
	l, ok := h.m[k]
	switch {
	case !ok || !now.Before(l.until):
		l = hotLease{quietSince: now}
		if read != nil {
			l.read = *read
		}
	case read != nil && *read != l.read:
		l.read = *read
		l.quietSince = now
	}
	l.until = now.Add(DefaultHotLease)
	l.detailUntil = l.until
	l.touchedAt = now
	if mutated {
		l.mutatedAt = now
		l.quietSince = now
	}
	h.putLocked(k, l, now)
}

// follow is touch for a read of k's record, which found st.
func (h *hotPRs) follow(k fullKey, now time.Time, st hotState) {
	h.mu.Lock()
	defer h.mu.Unlock()
	l, ok := h.m[k]
	switch {
	case !ok || !now.Before(l.until):
		l = hotLease{quietSince: now}
	case l.followed != st:
		l.quietSince = now
	}
	l.followed = st
	l.until = now.Add(DefaultHotLease)
	l.recordUntil = l.until
	l.touchedAt = now
	h.putLocked(k, l, now)
}

// putLocked stores l and drops what is over, and beyond hotLeaseMax the leases touched longest
// ago, those that nobody reads the detail of first. h.mu is held.
func (h *hotPRs) putLocked(k fullKey, l hotLease, now time.Time) {
	if h.m == nil {
		h.m = map[fullKey]hotLease{}
	}
	h.m[k] = l
	for key, cur := range h.m {
		if !now.Before(cur.until) {
			delete(h.m, key)
		}
	}
	for len(h.m) > hotLeaseMax {
		var oldest fullKey
		first := true
		for key, cur := range h.m {
			if key != k && (first || cur.before(h.m[oldest], now)) {
				oldest, first = key, false
			}
		}
		if first {
			break
		}
		delete(h.m, oldest)
	}
}

// before reports whether l goes before other does.
func (l hotLease) before(other hotLease, now time.Time) bool {
	if a, b := now.Before(l.detailUntil), now.Before(other.detailUntil); a != b {
		return b
	}
	return l.touchedAt.Before(other.touchedAt)
}

// observe records the state a hot poll saw for k, restarting its quiet window when it
// differs from what the previous hot poll saw.
func (h *hotPRs) observe(k fullKey, st hotState, now time.Time) {
	h.mu.Lock()
	defer h.mu.Unlock()
	l, ok := h.m[k]
	if !ok {
		return
	}
	if l.polledOK && st != l.polled {
		l.quietSince = now
	}
	l.polled, l.polledOK = st, true
	h.m[k] = l
}

// drop immediately removes k from the hot lease map (e.g. once merged or closed).
func (h *hotPRs) drop(k fullKey) {
	h.mu.Lock()
	defer h.mu.Unlock()
	delete(h.m, k)
}

// active returns all non-expired leases at now, pruning expired entries in place.
func (h *hotPRs) active(now time.Time) []hotLeasedKey {
	h.mu.Lock()
	defer h.mu.Unlock()
	if len(h.m) == 0 {
		return nil
	}
	var out []hotLeasedKey
	for k, l := range h.m {
		if !now.Before(l.until) {
			delete(h.m, k)
			continue
		}
		out = append(out, hotLeasedKey{key: k, lease: l})
	}
	return out
}

// eligibleHot evaluates leases against the cached detail entries under c.mu, and those of who
// follows the record against that, as there may be no detail, or one nobody reads. Entries
// that are no longer open are returned in closed so the caller can drop them from hotPRs
// without nesting locks.
func (c *fullCache) eligibleHot(leases []hotLeasedKey, now time.Time) (candidates []hotCandidate, closed []fullKey) {
	c.mu.Lock()
	defer c.mu.Unlock()
	for _, item := range leases {
		var p PullRequest
		settled := true // no read is on its way that tells more
		if now.Before(item.lease.recordUntil) {
			p, _ = c.records.get(item.key)
		} else if held, ok := c.m[item.key]; ok {
			e := c.shown(item.key, held)
			p, settled = e.d.PullRequest, !e.stale && !e.written
		} else {
			continue
		}
		if p.State != PullRequestOpen {
			closed = append(closed, item.key)
			continue
		}
		if p.ID == "" || !settled || now.Sub(item.lease.quietSince) >= DefaultHotQuiet {
			continue
		}
		pendingChecks := p.Checks.State == RollupPending
		unknownMerge := unresolved(p)
		recentlyMutated := !item.lease.mutatedAt.IsZero() && now.Sub(item.lease.mutatedAt) < DefaultHotMutateWindow
		if !pendingChecks && !unknownMerge && !recentlyMutated && !c.records.mergeInDoubt(p.ID) {
			continue
		}
		candidates = append(candidates, hotCandidate{
			key:       item.key,
			id:        p.ID,
			detail:    now.Before(item.lease.detailUntil),
			asked:     c.records.fastAsked(p.ID),
			touchedAt: item.lease.touchedAt,
		})
	}
	return candidates, closed
}

// hotInterval returns the effective foreground hot-poll interval, floored by MinGap when
// enabled (HotPollInterval > 0). Returns 0 when disabled.
func (s *Store) hotInterval() time.Duration {
	if s.opts.HotPollInterval <= 0 {
		return 0
	}
	return max(s.opts.HotPollInterval, s.opts.MinGap)
}

// hasEligibleHot reports whether at least one leased PR is eligible for a hot poll at now.
func (s *Store) hasEligibleHot(now time.Time) bool {
	leases := s.hot.active(now)
	if len(leases) == 0 {
		return false
	}
	candidates, closed := s.full.eligibleHot(leases, now)
	for _, k := range closed {
		s.hot.drop(k)
	}
	return len(candidates) > 0
}

// eligibleHotTargets returns up to maxHotPRs unique eligible hot PR candidates: those with an
// open detail first, and of each kind those that a fast poll asked for longest ago. Of those
// asked for together, or never, the most recently touched goes first.
func (s *Store) eligibleHotTargets(now time.Time) []hotCandidate {
	leases := s.hot.active(now)
	if len(leases) == 0 {
		return nil
	}
	candidates, closed := s.full.eligibleHot(leases, now)
	for _, k := range closed {
		s.hot.drop(k)
	}
	if len(candidates) == 0 {
		return nil
	}
	slices.SortFunc(candidates, func(a, b hotCandidate) int {
		if a.detail != b.detail {
			if a.detail {
				return -1
			}
			return 1
		}
		return cmp.Or(cmp.Compare(a.asked, b.asked), b.touchedAt.Compare(a.touchedAt),
			cmp.Compare(a.key.slug, b.key.slug), cmp.Compare(a.key.number, b.key.number))
	})
	var details, followed []hotCandidate
	seen := make(map[string]bool, len(candidates))
	for _, cand := range candidates {
		switch {
		case seen[cand.id]:
		case cand.detail:
			details = append(details, cand)
		default:
			followed = append(followed, cand)
		}
		seen[cand.id] = true
	}
	details = details[:min(len(details), maxHotPRs-min(len(followed), hotFollowedPlaces))]
	return append(details, followed[:min(len(followed), maxHotPRs-len(details))]...)
}

// eligibleHotIDs returns the node ids of eligibleHotTargets.
func (s *Store) eligibleHotIDs(now time.Time) []string {
	targets := s.eligibleHotTargets(now)
	if len(targets) == 0 {
		return nil
	}
	ids := make([]string, len(targets))
	for i, t := range targets {
		ids[i] = t.id
	}
	return ids
}

// touchHot refreshes k's hot lease (or drops it when p is closed/merged) and arms
// hotNext when transitioning into an eligible foreground hot set.
func (s *Store) touchHot(k fullKey, p PullRequest, mutated bool) {
	if p.State != "" && p.State != PullRequestOpen {
		s.hot.drop(k)
		return
	}
	now := s.opts.Now()
	read := hotStateOf(p)
	s.hot.touch(k, now, mutated, &read)
	s.armHotPoll(now)
}

// touchHotMutated refreshes k's hot lease with mutatedAt stamped after invalidateFull,
// dropping k immediately if the cached entry is already closed or merged.
func (s *Store) touchHotMutated(k fullKey) {
	if e, ok := s.full.entry(k); ok && e.d.PullRequest.State != "" && e.d.PullRequest.State != PullRequestOpen {
		s.hot.drop(k)
		return
	}
	now := s.opts.Now()
	s.hot.touch(k, now, true, nil)
	s.armHotPoll(now)
}

func (s *Store) armHotPoll(now time.Time) {
	hotInt := s.hotInterval()
	if hotInt <= 0 || !s.hasEligibleHot(now) {
		return
	}
	wake := false
	s.mu.Lock()
	if s.hotNext.IsZero() {
		s.hotNext = now.Add(hotInt)
		wake = true
	}
	s.mu.Unlock()
	if wake && s.presence() == PresenceForeground {
		s.nudge()
	}
}

// nextScheduledLocked chooses between jobPoll and jobHotPoll when auth is good.
// Called with s.mu held.
func (s *Store) nextScheduledLocked(now time.Time, pres Presence, hotEligible bool) (*job, time.Time) {
	pollAt := laterOf(s.pollNext, s.pauseUntil)
	if !hotEligible {
		// Clear hotNext when foreground has no eligible hot PRs so the next hot PR waits
		// a full HotPollInterval instead of firing immediately on a stale timestamp.
		// Keep hotNext while away (Background/None) so returning to foreground after
		// >= HotPollInterval polls promptly.
		if pres == PresenceForeground {
			s.hotNext = time.Time{}
		}
		return &job{kind: jobPoll}, pollAt
	}
	hotInt := s.hotInterval()
	if s.hotNext.IsZero() {
		s.hotNext = now.Add(hotInt)
	}
	hotAt := laterOf(s.hotNext, s.pauseUntil)
	skipWindow := min(hotInt/3, hotSkipMax)
	if !pollAt.After(laterOf(hotAt, now).Add(skipWindow)) {
		return &job{kind: jobPoll}, pollAt
	}
	return &job{kind: jobHotPoll}, hotAt
}

// ---- PullRequestHot wire decode and application --------------------------------

type hotNodeJSON struct {
	fingerprintJSON
	IsDraft          bool   `json:"isDraft"`
	Mergeable        string `json:"mergeable"`
	MergeStateStatus string `json:"mergeStateStatus"`
}

type hotNode struct {
	fp               prFingerprint
	Draft            bool
	Mergeable        Mergeable
	MergeStateStatus MergeStateStatus
}

func decodeHotNodes(data []byte) ([]hotNode, error) {
	var env struct {
		Nodes []*hotNodeJSON `json:"nodes"`
	}
	if err := json.Unmarshal(data, &env); err != nil {
		return nil, fmt.Errorf("decode pull request hot: %w", err)
	}
	if env.Nodes == nil {
		return nil, errors.New("decode pull request hot: no answer for any of them")
	}
	out := make([]hotNode, 0, len(env.Nodes))
	for _, n := range env.Nodes {
		if n == nil || n.ID == "" || (n.Typename != "" && n.Typename != "PullRequest") {
			continue
		}
		fps := mapFingerprints([]fingerprintJSON{n.fingerprintJSON}, true)
		if len(fps) == 0 {
			continue
		}
		out = append(out, hotNode{
			fp:               fps[0],
			Draft:            n.IsDraft,
			Mergeable:        Mergeable(n.Mergeable),
			MergeStateStatus: MergeStateStatus(n.MergeStateStatus),
		})
	}
	return out, nil
}

// hotPoll runs one foreground PullRequestHot request on the primary worker.
func (s *Store) hotPoll(ctx context.Context) {
	if s.opts.HotPollInterval <= 0 || s.presence() != PresenceForeground {
		return
	}
	start := s.opts.Now()
	targets := s.eligibleHotTargets(start)
	if len(targets) == 0 {
		s.mu.Lock()
		s.hotNext = time.Time{}
		s.hotFailures = 0
		s.mu.Unlock()
		return
	}
	ids := make([]string, len(targets))
	for i, t := range targets {
		ids[i] = t.id
	}
	data, fpSeq, hotStart, err := s.callMeta(ctx, queryPullRequestHot, map[string]any{"ids": ids})
	if ctx.Err() != nil {
		return
	}
	var partial *PartialError
	if err != nil && !errors.As(err, &partial) {
		s.hotPollFailed(err)
		return
	}
	nodes, err := decodeHotNodes(data)
	if err != nil {
		s.hotPollFailed(err)
		return
	}
	if partial != nil {
		if e := partial.Unplaced(); e != nil {
			s.log.Warn("gh hot poll partial errors", "err", e)
		}
	}
	s.applyHotPoll(targets, nodes, partial == nil, fpSeq, hotStart, start)
}

func (s *Store) hotPollFailed(err error) {
	now := s.opts.Now()
	hotInt := s.hotInterval()
	s.mu.Lock()
	if hotInt <= 0 {
		s.hotNext = time.Time{}
	} else if isGlobal(err) && (s.authBad || now.Before(s.pauseUntil)) {
		// Global pause or auth check holds it; reset next slot after hotInt so a short
		// pause still spaces cleanly.
		s.hotNext = now.Add(hotInt)
	} else {
		s.hotFailures++
		s.hotNext = now.Add(backoff(hotInt, s.opts.MaxBackoff, s.hotFailures, s.opts.Rand()))
	}
	s.mu.Unlock()
	if !isRefused(err) {
		s.log.Warn("gh hot poll failed", "err", err)
	}
}

// applyHotPoll puts the answer into the records (learn), which is all that shows it, and
// schedules the next fast poll. The regular poll keeps its own baseline, so the changes
// that a fast poll shows early are still the next regular one's to announce
// (PullRequestChanged, pr_changes.go).
func (s *Store) applyHotPoll(targets []hotCandidate, nodes []hotNode, complete bool, fpSeq uint64, hotStart, start time.Time) {
	now := s.opts.Now()
	ids := make([]string, len(targets))
	for i, t := range targets {
		ids[i] = t.id
	}
	s.records.tookTurn(ids, fpSeq, true)
	byID := make(map[string]hotNode, len(nodes))
	answers := make([]answer, 0, len(nodes))
	for _, n := range nodes {
		byID[n.fp.ID] = n
		answers = append(answers, hotAnswer(n, fpSeq, hotStart))
	}
	for _, t := range targets {
		n, ok := byID[t.id]
		if ok {
			s.hot.observe(t.key, hotStateOfNode(n), now)
		}
		// One that is closed, deleted or transferred (a null node) is not asked for again.
		if ok && n.fp.State != PullRequestOpen || !ok && complete {
			s.hot.drop(t.key)
		}
	}
	changed, _ := s.learn(answers)
	s.announceLists(changed)

	end := s.opts.Now()
	hotInt := s.hotInterval()
	s.mu.Lock()
	s.hotFailures = 0
	if hotInt > 0 {
		s.hotNext = end.Add(hotInt)
	} else {
		s.hotNext = time.Time{}
	}
	next := s.hotNext.Sub(end)
	s.mu.Unlock()
	s.log.Debug("gh hot poll", "asked", len(targets), "returned", len(nodes), "changed", len(changed),
		"dur", end.Sub(start).Round(time.Millisecond).String(),
		"next_in", max(0, next).Round(time.Second).String())
}
