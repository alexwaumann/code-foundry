package gh

import (
	"fmt"
	"sync/atomic"
	"testing"
	"time"
)

// What a record has and what a detail is worth that came with an answer, by when its request
// was sent and what it knows, not by when it lands.
func TestRecordOrdersAnswers(t *testing.T) {
	t0 := time.Date(2026, 12, 15, 12, 0, 0, 0, time.UTC)
	base := fakePR("PR_1", "o/r", 1, t0)
	base.Checks = CheckRollup{State: RollupPending, Total: 12, Passed: 1, Failed: 1, Pending: 10}
	with := func(edits ...func(*PullRequest)) PullRequest {
		p := base
		for _, edit := range edits {
			edit(&p)
		}
		return p
	}
	later := func(p *PullRequest) { p.UpdatedAt = t0.Add(time.Second) }
	earlier := func(p *PullRequest) { p.UpdatedAt = t0.Add(-time.Second) }
	ticked := func(p *PullRequest) { p.Checks.Passed, p.Checks.Pending = 4, 7 }
	rerun := func(p *PullRequest) { p.Checks.Passed, p.Checks.Failed = 2, 0 } // as many in all and to come
	pushed := func(p *PullRequest) {
		later(p)
		p.HeadSHA, p.Checks = "pushed", CheckRollup{State: RollupPending, Total: 12, Pending: 12}
	}
	merged := func(p *PullRequest) { p.State = PullRequestMerged }
	draft := func(p *PullRequest) { p.Draft = true }
	computing := func(p *PullRequest) { p.Mergeable, p.MergeStateStatus = MergeableUnknown, "UNKNOWN" }
	conflicting := func(p *PullRequest) { p.Mergeable, p.MergeStateStatus = MergeableConflicting, "DIRTY" }
	renamed := func(p *PullRequest) { p.Title = "Another title" }

	read := func(p PullRequest) answer { return readAnswer(p, 0, t0) }
	poll := func(p PullRequest) answer { return fingerprintAnswer(fingerprintOf(p), 0, t0) }
	fast := func(p PullRequest) answer {
		return hotAnswer(hotNode{fingerprintOf(p), p.Draft, p.Mergeable, p.MergeStateStatus}, 0, t0)
	}
	noChecks := func(p PullRequest) answer {
		f := fingerprintOf(p)
		f.HasChecks, f.Checks = false, CheckRollup{}
		return fingerprintAnswer(f, 0, t0)
	}
	checks := func(p PullRequest) answer { return answer{pr: p, has: hasChecks, at: t0} }
	closedRead := func(p PullRequest) answer { // the summary that a closed one is fetched with
		p.Mergeable, p.MergeStateStatus, p.ReviewDecision, p.Comments, p.Reviews, p.ReviewRequests = "", "", "", 0, 0, nil
		return read(p)
	}

	// step is an answer to the request seq, applied when sent requests had been sent.
	type step struct {
		a         answer
		seq, sent uint64
		want      PullRequest
		worth     verdict
	}
	for _, tc := range []struct {
		name  string
		steps []step
	}{
		{"the checks move and updatedAt does not", []step{
			{read(base), 1, 1, base, copyCurrent},
			{fast(with(ticked)), 2, 2, with(ticked), copyCurrent},
		}},
		{"as many checks in all, but others", []step{
			{read(base), 1, 1, base, copyCurrent},
			{poll(with(rerun)), 2, 2, with(rerun), copyCurrent},
			{poll(base), 3, 3, base, copyCurrent},
		}},
		{"a read that a push overtook", []step{
			{read(base), 1, 1, base, copyCurrent},
			{poll(with(pushed)), 3, 3, with(pushed), copyCurrent},
			{read(base), 2, 3, with(pushed), copyOld},
			{read(with(pushed, renamed)), 4, 4, with(pushed, renamed), copyCurrent},
		}},
		{"a poll that a read of the push overtook", []step{
			{read(with(pushed)), 2, 2, with(pushed), copyCurrent},
			{poll(base), 1, 2, with(pushed), copyOld},
		}},
		{"a read that overlapped with a poll and says the same", []step{
			{poll(base), 2, 2, PullRequest{}, copyCurrent},
			{read(base), 1, 2, base, copyCurrent},
		}},
		{"nobody knows which checks are newer until one is asked for after both", []step{
			{read(base), 1, 1, base, copyCurrent},
			{poll(with(ticked)), 2, 4, with(ticked), copyCurrent},
			{read(base), 3, 5, with(ticked), copyOldChecks},
			{read(with(ticked)), 5, 5, with(ticked), copyOldChecks},
			{read(with(rerun)), 6, 6, with(rerun), copyCurrent},
		}},
		{"nobody knows which state is newer", []step{
			{read(base), 1, 2, base, copyCurrent},
			{poll(with(merged)), 2, 3, base, copyOld},
			{poll(with(merged)), 4, 4, with(merged), copyCurrent},
		}},
		{"GitHub never catches up", []step{
			{poll(with(later)), 1, 3, PullRequest{}, copyCurrent},
			{read(base), 2, 4, with(later), copyOld},
			{read(base), 4, 4, with(later), copyOld}, // on its way when the first landed
			{read(base), 5, 5, base, copyCurrent},
		}},
		{"an old answer long after GitHub confirmed the later one", []step{
			{poll(with(later, merged)), 1, 1, PullRequest{}, copyCurrent},
			{read(with(later, merged)), 2, 2, with(later, merged), copyCurrent},
			{poll(base), 3, 3, with(later, merged), copyOld},
			{poll(with(later, merged)), 4, 4, with(later, merged), copyCurrent},
			{poll(base), 5, 5, with(later, merged), copyOld},
			{poll(base), 6, 6, base, copyCurrent}, // it insists
			{poll(with(later, merged)), 7, 7, with(later, merged), copyCurrent},
			{poll(with(later, merged)), 8, 8, with(later, merged), copyCurrent},
			{poll(with(later, merged)), 9, 9, with(later, merged), copyCurrent},
			{poll(base), 10, 10, with(later, merged), copyOld},
		}},
		{"a late answer after GitHub caught up", []step{
			{poll(with(later)), 3, 5, PullRequest{}, copyCurrent},
			{read(with(earlier)), 2, 5, with(later), copyOld},
			{read(with(later)), 8, 8, with(later), copyCurrent},
			{read(with(earlier)), 6, 8, with(later), copyOld},
		}},
		{"a poll's answer erases nothing that it lacks", []step{
			{read(base), 1, 1, base, copyCurrent},
			{noChecks(with(later)), 2, 2, with(later), copyCurrent},
			{poll(with(later, ticked)), 3, 3, with(later, ticked), copyCurrent},
			{fast(with(later, ticked, draft)), 4, 4, with(later, ticked, draft), copyCurrent},
		}},
		{"a closed one's summary erases nothing either", []step{
			{read(base), 1, 1, base, copyCurrent},
			{closedRead(with(later, merged, renamed)), 2, 2, with(later, merged, renamed), copyCurrent},
		}},
		{"the checks of a commit that is no longer the head", []step{
			{read(with(pushed)), 1, 1, with(pushed), copyCurrent},
			{checks(with(ticked)), 2, 2, with(pushed), copyCurrent},
		}},
		{"the checks alone", []step{
			{read(base), 1, 1, base, copyCurrent},
			{checks(with(ticked)), 2, 4, with(ticked), copyCurrent},
			{checks(base), 3, 4, with(ticked), copyOldChecks},
		}},
		{"a push without its checks", []step{
			{read(base), 1, 1, base, copyCurrent},
			{noChecks(with(pushed)), 2, 2, with(pushed, func(p *PullRequest) { p.Checks = CheckRollup{} }), copyCurrent},
		}},
		{"GitHub computes the mergeability again: a fast poll says nothing, a read does", []step{
			{read(base), 1, 1, base, copyCurrent},
			{fast(with(computing)), 2, 2, base, copyCurrent},
			{read(with(computing)), 3, 3, with(computing), copyCurrent},
			{fast(with(conflicting)), 4, 4, with(conflicting), copyCurrent},
		}},
		{"mergeability that an overlapping answer knew", []step{
			{fast(base), 2, 2, PullRequest{}, copyCurrent},
			{read(with(computing)), 1, 2, base, copyCurrent},
		}},
		{"rows of SQLite: the one fetched last, and none over an answer", []step{
			{rowAnswer(base, t0), 0, 0, base, copyCurrent},
			{rowAnswer(with(ticked), t0.Add(time.Minute)), 0, 0, with(ticked), copyCurrent},
			{rowAnswer(base, t0), 0, 0, with(ticked), copyCurrent},
			{poll(with(rerun)), 1, 1, with(rerun), copyCurrent},
			{rowAnswer(base, t0.Add(time.Hour)), 0, 1, with(rerun), copyCurrent},
			{rowAnswer(with(earlier, renamed), t0.Add(time.Hour)), 0, 1, with(rerun), copyOld},
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var sent atomic.Uint64
			rs := records{reqSeq: &sent}
			for i, st := range tc.steps {
				sent.Store(st.sent)
				st.a.seq = st.seq
				o := rs.observe(fullKey{}, st.a)
				st.want.Revision = o.pr.Revision   // TestRevisionOrdersWhatIsShown
				st.want.Status = statusOf(st.want) // TestStatusAndNeeds
				if o.worth != st.worth {
					t.Errorf("answer %d is worth %v, want %v", i+1, o.worth, st.worth)
				}
				if st.want.ID == "" { // nobody has read it: a placeholder
					if !o.pr.Partial {
						t.Errorf("after answer %d: %+v, want a placeholder", i+1, o.pr)
					}
				} else if !samePullRequestValue(o.pr, st.want) {
					t.Errorf("after answer %d:\n got %+v\nwant %+v", i+1, o.pr, st.want)
				}
			}
		})
	}
}

// A change that this store made stays over what GitHub says from before it, and over nothing
// that came after.
func TestRecordKeepsOwnWrites(t *testing.T) {
	t0 := time.Date(2026, 12, 15, 12, 0, 0, 0, time.UTC)
	base := fakePR("PR_1", "o/r", 1, t0)
	k := fullKey{"o/r", 1}
	at := func(sec int, state PullRequestState) PullRequest {
		p := base
		p.State, p.UpdatedAt = state, t0.Add(time.Duration(sec)*time.Second)
		return p
	}
	// The write closes it: ten seconds after the record, or GitHub does not say when.
	said, unsaid := t0.Add(10*time.Second), time.Time{}
	type step struct {
		pr   PullRequest
		want PullRequestState
		// before: its request was sent before the write was.
		before bool
	}
	const open, closed = PullRequestOpen, PullRequestClosed
	for _, tc := range []struct {
		name      string
		updatedAt time.Time
		after     time.Duration
		steps     []step
	}{
		{"GitHub lags, also once it had it", said, 0, []step{
			{at(0, open), closed, false}, {at(10, closed), closed, false}, {at(0, open), closed, false}, {at(0, open), closed, false},
		}},
		{"an edit from before the write", said, 0, []step{{at(5, open), closed, false}}},
		{"reopened on GitHub", said, 0, []step{{at(10, closed), closed, false}, {at(20, open), open, false}}},
		{"reopened on GitHub before anything else told of the write", said, 0, []step{{at(20, open), open, false}}},
		{"GitHub never has it", said, mergeMarkTTL, []step{{at(0, open), open, false}}},
		{"GitHub did not say when, and lags", unsaid, 0, []step{{at(0, open), closed, false}, {at(0, open), closed, false}}},
		{"GitHub did not say when, and an edit from before the write was on its way", unsaid, 0, []step{{at(5, open), closed, true}}},
		{"GitHub did not say when, and it was reopened", unsaid, 0, []step{{at(20, open), open, false}}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var sent atomic.Uint64
			now := t0
			rs := records{reqSeq: &sent, now: func() time.Time { return now }}
			rs.observe(k, readAnswer(base, sent.Add(1), now))
			early := sent.Add(1)
			if o := rs.write(k, ownWrite{state: closed, updatedAt: tc.updatedAt}); !o.changed || o.pr.State != closed {
				t.Fatalf("after the write: %+v", o)
			}
			now = now.Add(tc.after)
			for i, st := range tc.steps {
				seq := early
				if !st.before {
					seq = sent.Add(1)
				}
				if o := rs.observe(k, readAnswer(st.pr, seq, now)); o.pr.State != st.want {
					t.Errorf("after answer %d: %s, want %s", i+1, o.pr.State, st.want)
				}
			}
		})
	}
	t.Run("a read that overlapped with it told already that it was reopened", func(t *testing.T) {
		var rs records
		rs.observe(k, readAnswer(at(20, open), 1, t0))
		if o := rs.write(k, ownWrite{state: closed, updatedAt: said}); o.pr.State != open {
			t.Errorf("after the write: %s, want what came after it", o.pr.State)
		}
	})
}

// A base is of the head it was read with. It may have moved with a push, so the two are no
// commits to ask for a patch of.
func TestRecordCommitsAreOfOneRead(t *testing.T) {
	var rs records
	k, p := fullKey{"o/r", 1}, fakePR("PR_1", "o/r", 1, time.Date(2026, 12, 15, 12, 0, 0, 0, time.UTC))
	p.HeadSHA, p.BaseSHA = "h1", "b1"
	rebased := p
	rebased.HeadSHA, rebased.BaseSHA, rebased.UpdatedAt = "h2", "b2", p.UpdatedAt.Add(time.Second)
	for i, st := range []struct {
		a          answer
		head, base string
	}{
		{readAnswer(p, 1, p.UpdatedAt), "h1", "b1"},
		{fingerprintAnswer(fingerprintOf(rebased), 2, p.UpdatedAt), "h2", ""},
		{readAnswer(rebased, 3, p.UpdatedAt), "h2", "b2"},
	} {
		rs.observe(k, st.a)
		if head, base := rs.commits(k); head != st.head || base != st.base {
			t.Errorf("after answer %d: %s and %q, want %s and %q", i+1, head, base, st.head, st.base)
		}
	}
}

// The revision grows with every change of what is shown and with nothing else, over a record that
// was dropped, another that takes the name, and a restart.
func TestRevisionOrdersWhatIsShown(t *testing.T) {
	t0 := time.Date(2026, 12, 15, 12, 0, 0, 0, time.UTC)
	var sent atomic.Uint64
	now := t0
	clock := func() time.Time { return now }
	rs := &records{reqSeq: &sent, now: clock}
	k := fullKey{"o/r", 1}
	base := fakePR("PR_1", "o/r", 1, t0)
	ticked := base
	ticked.Checks.Passed++
	var last int64
	var shown PullRequest
	for _, st := range []struct {
		name string
		do   func() observed
		grow bool
	}{
		{"the first read", func() observed { return rs.observe(k, readAnswer(base, sent.Add(1), now)) }, true},
		{"the same again", func() observed { return rs.observe(k, readAnswer(base, sent.Add(1), now)) }, false},
		{"a check in the fast poll", func() observed {
			return rs.observe(k, hotAnswer(hotNode{fingerprintOf(ticked), ticked.Draft, ticked.Mergeable, ticked.MergeStateStatus}, sent.Add(1), now))
		}, true},
		{"and back", func() observed { return rs.observe(k, readAnswer(base, sent.Add(1), now)) }, true},
		{"a write of the app", func() observed {
			return rs.write(k, ownWrite{state: PullRequestClosed, updatedAt: t0.Add(time.Second)})
		}, true},
		{"a comment of the user", func() observed {
			return rs.write(k, ownWrite{rest: []func(*PullRequest){func(p *PullRequest) { p.Comments = 9 }}})
		}, true},
		{"a write of nothing", func() observed { return rs.write(k, ownWrite{}) }, false},
		{"another pull request with the name", func() observed {
			return rs.observe(fullKey{}, readAnswer(fakePR("PR_2", "o/r", 1, t0), sent.Add(1), now))
		}, true},
		{"the first one after it was dropped", func() observed {
			rs.prune(0, nil)
			return rs.observe(k, readAnswer(base, sent.Add(1), now))
		}, true},
		{"after a restart", func() observed {
			now = now.Add(time.Second)
			rs = &records{reqSeq: &sent, now: clock}
			return rs.observe(k, rowAnswer(base, t0))
		}, true},
	} {
		o := st.do()
		if grew := o.pr.Revision > last; grew != st.grow || o.changed != st.grow || !grew && o.pr.Revision != last {
			t.Errorf("%s: from revision %d to %d, changed %v; want it to grow: %v", st.name, last, o.pr.Revision, o.changed, st.grow)
		}
		last, shown = o.pr.Revision, o.pr
	}
	if got := rs.shown(PullRequest{ID: "PR_1"}); got.Revision != shown.Revision {
		t.Errorf("a list's row has revision %d, the record %d", got.Revision, shown.Revision)
	}
}

// A detail whose checks moved and moved back has other runs than GitHub: the counts alone do
// not make it current again.
func TestChecksThatMovedAndCameBack(t *testing.T) {
	s := idleStore(t)
	k := fullKey{"o/r", 1}
	p := fakePR("PR_1", "o/r", 1, time.Now())
	p.Checks = CheckRollup{State: RollupPending, Total: 12, Passed: 4, Pending: 8}
	s.putFull(k, FullPullRequest{PullRequest: p, FetchedAt: s.opts.Now()})
	moved := p
	moved.Checks.Passed, moved.Checks.Pending = 5, 7
	for _, seen := range []PullRequest{moved, p} {
		s.learnPoll(s.opts.Now(), fingerprintOf(seen))
		e, _ := s.full.entry(k)
		if e.d.PullRequest.Checks != seen.Checks || !e.checksStale {
			t.Errorf("shows %+v, checks to be read %v; want %+v, true", e.d.PullRequest.Checks, e.checksStale, seen.Checks)
		}
	}
}

// A repository has two names for a while when it was renamed, and its old one may go to
// another: a record follows its pull request.
func TestRecordFollowsItsPullRequest(t *testing.T) {
	t0 := time.Date(2026, 12, 15, 12, 0, 0, 0, time.UTC)
	rs := records{canonical: func(slug string) string {
		if slug == "o/old" {
			return "o/new"
		}
		return ""
	}}
	p := fakePR("PR_1", "o/new", 1, t0)
	rs.observe(fullKey{}, readAnswer(p, 1, t0))
	if got, ok := rs.get(fullKey{"o/old", 1}); !ok || got.ID != "PR_1" {
		t.Errorf("under the local name: %+v, %v", got, ok)
	}
	p.Title = "Edited"
	if o := rs.observe(fullKey{"o/old", 1}, readAnswer(p, 2, t0)); !o.changed {
		t.Error("a read under the local name did not reach the record")
	}
	if got, _ := rs.get(fullKey{"o/new", 1}); got.Title != "Edited" {
		t.Errorf("under GitHub's name: %q", got.Title)
	}
	// Another repository takes the name: the row of the first is still its own.
	other := fakePR("PR_other", "o/new", 1, t0)
	rs.observe(fullKey{}, readAnswer(other, 3, t0))
	if got := rs.shown(p); got.ID != "PR_1" || got.Title != "Edited" {
		t.Errorf("the first one's row shows %+v", got)
	}
	if got, _ := rs.get(fullKey{"o/new", 1}); got.ID != "PR_other" {
		t.Errorf("the name leads to %s", got.ID)
	}
	rs.prune(1, map[string]bool{"PR_1": true, "PR_other": true})
	if rs.shown(PullRequest{ID: "PR_1"}).Title != "Edited" {
		t.Error("the one that lost its name was pruned although a list holds it")
	}
}

// Records are bounded, but one that a list, a mark or a cached detail holds is never dropped.
func TestPruneRecordsKeepsWhatIsHeld(t *testing.T) {
	s := idleStore(t)
	t0 := s.opts.Now()
	pr := func(n int) PullRequest { return fakePR(fmt.Sprintf("PR_%d", n), "o/r", n, t0) }
	var rows []PullRequest
	for n := 1; n <= 6; n++ {
		rows = append(rows, pr(n))
	}
	s.recordRows("", rows, t0)
	s.updateLists(noSearch, func(*Snapshot, viewpoint) {
		s.polledLists.dashboard.Reviewed = rows[:1]
		s.polledLists.projects.Merged.PullRequests = rows[1:2]
		s.marks[fullKey{"o/r", 3}] = &listMark{id: "PR_3", at: t0}
	})
	s.branches.set(branchKey{"o/r", "branch-4"}, BranchPullRequests{PullRequests: rows[3:4]})
	s.putFull(fullKey{"o/r", 5}, FullPullRequest{PullRequest: pr(5), FetchedAt: t0})
	s.prDetails.land(fullKey{"o/r", 6}, PullRequestDetail{PullRequest: pr(6), FetchedAt: t0}, s.reqSeq.Add(1))
	for n := 7; n <= recordsMax+50; n++ {
		s.recordRows("", []PullRequest{pr(n)}, t0)
	}
	s.pruneRecords()
	if n := len(s.records.byID); n != recordsMax || len(s.records.byKey) != n {
		t.Errorf("%d records by id, %d by name, want %d", n, len(s.records.byKey), recordsMax)
	}
	for n := 1; n <= 6; n++ {
		if _, ok := s.records.get(fullKey{"o/r", n}); !ok {
			t.Errorf("the record of #%d was dropped", n)
		}
	}
	if _, ok := s.records.get(fullKey{"o/r", 7}); ok {
		t.Error("the one used longest ago is still there")
	}
}
