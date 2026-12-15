package gh

import (
	"sync/atomic"
	"testing"
	"time"
)

func TestLastSeenJudge(t *testing.T) {
	t0 := time.Date(2026, 12, 15, 12, 0, 0, 0, time.UTC)
	k := fullKey{"o/r", 1}
	polled := PullRequest{
		ID: "PR_1", Repo: "o/r", Number: 1, State: PullRequestOpen, HeadSHA: "a", UpdatedAt: t0,
		Checks: CheckRollup{State: RollupPending, Total: 2, Pending: 2}, Mergeable: MergeableMergeable, MergeStateStatus: "CLEAN",
	}
	with := func(edit func(*PullRequest)) PullRequest {
		p := polled
		edit(&p)
		return p
	}
	older := with(func(p *PullRequest) { p.UpdatedAt = t0.Add(-time.Second) })
	checks := with(func(p *PullRequest) { p.Checks.Passed, p.Checks.Pending = 1, 1 })
	merged := with(func(p *PullRequest) { p.State = PullRequestMerged })
	unknown := with(func(p *PullRequest) { p.Mergeable, p.MergeStateStatus = MergeableUnknown, "UNKNOWN" })

	// The poll is request 5. When its answer is applied, 8 have been sent; when the first
	// copy lands, 10 have.
	type landing struct {
		pr   PullRequest
		seq  uint64
		want verdict
	}
	for _, tc := range []struct {
		name  string
		seen  PullRequest
		lands []landing
	}{
		{"the same state", polled, []landing{{polled, 7, copyCurrent}}},
		{"asked before a poll that saw it move", polled, []landing{{polled, 4, copyOld}}},
		{"a later updatedAt", polled, []landing{{with(func(p *PullRequest) { p.UpdatedAt = t0.Add(time.Second) }), 7, copyCurrent}}},
		{"no updatedAt", polled, []landing{{with(func(p *PullRequest) { p.UpdatedAt = time.Time{} }), 7, copyCurrent}}},
		{"an earlier one, and all that were on their way with it", polled, []landing{{older, 7, copyOld}, {older, 10, copyOld}, {older, 11, copyCurrent}}},
		{"an earlier one asked for after the poll", polled, []landing{{older, 9, copyOld}, {older, 11, copyCurrent}}},
		{"other checks", polled, []landing{{checks, 7, copyOldChecks}}},
		{"other checks asked for after the poll", polled, []landing{{checks, 9, copyCurrent}}},
		{"nobody knows which checks are newer until someone asks again", polled, []landing{{checks, 7, copyOldChecks}, {polled, 9, copyOldChecks}, {checks, 11, copyCurrent}}},
		{"another state", polled, []landing{{merged, 7, copyOld}, {polled, 9, copyOld}, {merged, 11, copyCurrent}}},
		{"another state asked for after the poll", polled, []landing{{merged, 9, copyCurrent}}},
		{"mergeability that the poll already knew", polled, []landing{{unknown, 7, copyOld}}},
		{"mergeability that the poll did not know yet", unknown, []landing{{polled, 7, copyCurrent}}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var sent atomic.Uint64
			l := lastSeen{reqSeq: &sent}
			sent.Store(8)
			l.note(k, stateOf(tc.seen), 5, true)
			sent.Store(10)
			for i, c := range tc.lands {
				if got := l.judge(k, c.pr, c.seq); got != c.want {
					t.Errorf("copy %d (request %d): %v, want %v", i+1, c.seq, got, c.want)
				}
			}
		})
	}
}

func TestLastSeenIsBounded(t *testing.T) {
	var l lastSeen
	for i := 1; i <= fullCacheMax*10; i++ {
		l.note(fullKey{"o/r", i}, hotNode{}, uint64(i), true)
		if _, ok := l.m[fullKey{"o/r", i}]; !ok || len(l.m) > fullCacheMax*4 {
			t.Fatalf("after %d: kept the newest %v, %d in all", i, ok, len(l.m))
		}
	}
}

// What a hot poll told is kept for a read on the read lane, as a poll's is.
func TestReadAnsweredBeforeAHotPoll(t *testing.T) {
	t0 := time.Date(2026, 12, 15, 12, 0, 0, 0, time.UTC)
	k := fullKey{"o/r", 1}
	old := PullRequest{
		ID: "PR_1", Repo: "o/r", Number: 1, State: PullRequestOpen, HeadSHA: "a", UpdatedAt: t0,
		Checks: CheckRollup{State: RollupPending, Total: 2, Pending: 2}, Mergeable: MergeableUnknown, MergeStateStatus: "UNKNOWN",
	}
	for _, tc := range []struct {
		name               string
		edit               func(*PullRequest)
		stale, checksStale bool
	}{
		{"a check passed", func(p *PullRequest) { p.Checks.Passed, p.Checks.Pending = 1, 1 }, false, true},
		{"mergeability computed", func(p *PullRequest) { p.Mergeable, p.MergeStateStatus = MergeableMergeable, "CLEAN" }, true, false},
		{"an edit", func(p *PullRequest) { p.UpdatedAt = t0.Add(time.Second) }, true, false},
		{"nothing", func(*PullRequest) {}, false, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var sent atomic.Uint64
			c := fullCache{seen: lastSeen{reqSeq: &sent}}
			c.putWithSeq(k, FullPullRequest{PullRequest: old, FetchedAt: t0}, 1)
			now := old
			tc.edit(&now)
			sent.Store(3) // the hot poll is 2, the read 3
			c.applyHotAt([]hotNode{stateOf(now)}, 2, t0)
			c.putWithSeq(k, FullPullRequest{PullRequest: old, FetchedAt: t0}, 3)
			if e, _ := c.entry(k); e.stale != tc.stale || e.checksStale != tc.checksStale {
				t.Errorf("stale %v, checks stale %v, want %v and %v", e.stale, e.checksStale, tc.stale, tc.checksStale)
			}
			sent.Store(4)
			c.putWithSeq(k, FullPullRequest{PullRequest: now, FetchedAt: t0}, 4)
			if e, _ := c.entry(k); e.stale || e.checksStale {
				t.Errorf("the next read is not current: stale %v, checks stale %v", e.stale, e.checksStale)
			}
		})
	}
}
