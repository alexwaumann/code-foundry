package gh

import (
	"strings"
	"time"
)

// What a merge changes besides the pull request that was merged: its base branch has new
// commits. Checkouts that have the base are behind it until they are fetched, which the
// daemon does on PullRequestLanded, and the open pull requests with the same base may conflict
// by now, which GitHub works out again.

// PullRequestLanded says that a pull request was merged: by this store (Here), once its branch
// is dealt with, or by somebody else, when GitHub first says so of one that was open. It comes
// once for each.
type PullRequestLanded struct {
	// Slug is the repository as the store knows it.
	Slug             string
	Number           int
	HeadRef, BaseRef string
	Here             bool
}

// announceMerged publishes PullRequestLanded for p, and has the mergeability of the open pull
// requests with the same base looked at again if somebody looks at them: GitHub works it out
// anew, and changes nothing else of them that a poll would notice. Those that nobody looks at
// are left to whatever moves them next.
func (s *Store) announceMerged(p PullRequest, here bool) {
	publish(s, PullRequestLanded{Slug: strings.ToLower(s.Snapshot().LocalRepo(p.Repo)), Number: p.Number,
		HeadRef: p.HeadRef, BaseRef: p.BaseRef, Here: here})
	if p.BaseRef == "" {
		return
	}
	now, seq := s.opts.Now(), s.reqSeq.Load()
	watched := map[fullKey]bool{} // whether by its record
	for _, l := range s.hot.active(now) {
		watched[l.key] = now.Before(l.lease.recordUntil)
	}
	s.mu.Lock()
	for k, at := range s.followed {
		if now.Sub(at) <= followLease {
			watched[k] = true
		}
	}
	s.mu.Unlock()
	for k, byRecord := range watched {
		if s.records.baseMoved(k, p, seq) {
			s.hot.lookAgain(k, byRecord, now)
		}
	}
	s.armHotPoll(now)
}

// baseMovedLooks is how many answers have to tell the mergeability of a pull request whose base
// moved before it is believed: the first may be from before GitHub noticed.
const baseMovedLooks = 2

// baseMoved puts the mergeability of k in doubt, until baseMovedLooks answers to requests
// after seq have it, if k is open and has the base that merged was merged into.
func (rs *records) baseMoved(k fullKey, merged PullRequest, seq uint64) bool {
	rs.mu.Lock()
	defer rs.mu.Unlock()
	r := rs.find(k, "")
	if r == nil || r.pr.State != PullRequestOpen || !strings.EqualFold(r.pr.Repo, merged.Repo) || r.pr.BaseRef != merged.BaseRef {
		return false
	}
	r.baseMoved, r.baseLooks = max(seq, 1), baseMovedLooks
	return true
}

// mergeInDoubt reports whether the base of the pull request id moved since GitHub last told
// whether it can be merged.
func (rs *records) mergeInDoubt(id string) bool {
	rs.mu.Lock()
	defer rs.mu.Unlock()
	r := rs.byID[id]
	return r != nil && r.baseMoved != 0
}

// lookAgain restarts the quiet window of k, which somebody looks at: the detail, or with
// byRecord only the record.
func (h *hotPRs) lookAgain(k fullKey, byRecord bool, now time.Time) {
	h.mu.Lock()
	defer h.mu.Unlock()
	l, ok := h.m[k]
	if !ok || !now.Before(l.until) {
		l = hotLease{until: now.Add(DefaultHotLease), touchedAt: now}
	}
	if byRecord && !now.Before(l.recordUntil) {
		l.recordUntil = l.until
	}
	l.quietSince = now
	h.putLocked(k, l, now)
}
