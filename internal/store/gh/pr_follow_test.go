package gh

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
)

// followWorld is a store polling o/r, where pull request #9 is someone else's and in no list.
// It polls only when a test says so.
type followWorld struct {
	g   *fakeGitHub
	f   *fakeRunner
	b   *bus.Bus
	s   *Store
	clk *testClock
	t0  time.Time
}

func newFollowWorld(t *testing.T) followWorld {
	t.Helper()
	g, t0 := changeDrivenWorld()
	theirs := fakePR("PR_x", "o/r", 9, t0)
	theirs.Author, theirs.HeadRef = "someone", "feature-x"
	g.addPR(theirs)
	w := followWorld{g: g, f: &fakeRunner{}, b: bus.New(), clk: &testClock{}, t0: t0}
	w.f.setDoc(answerPullRequest(g))
	w.s = startHotStore(t, w.f, w.b, func(o *Options) {
		o.Now = w.clk.now
		o.HotPollInterval = 1000 * time.Hour // the tests run it themselves
	})
	if err := w.s.Track("o/r"); err != nil {
		t.Fatal(err)
	}
	pollOnce(t, w.s, w.f)
	return w
}

func (w followWorld) summary(t *testing.T, number int) PullRequest {
	t.Helper()
	p, err := w.s.PullRequestSummary(context.Background(), "O/R", number)
	if err != nil {
		t.Fatal(err)
	}
	return p
}

func (w followWorld) checks(t *testing.T) PullRequestDetail {
	t.Helper()
	d, err := w.s.PullRequestChecks(context.Background(), "o/r", 9)
	if err != nil {
		t.Fatal(err)
	}
	return d
}

// asked are the requests that fn made, in order.
func (w followWorld) asked(fn func()) []string {
	from := w.f.ncalls()
	fn()
	return append([]string{}, w.f.opsSince(from)...)
}

func (w followWorld) pending(passed int) CheckRollup {
	c := CheckRollup{State: RollupPending, Total: 12, Passed: passed, Pending: 12 - passed}
	w.g.edit("PR_x", func(p *PullRequest) { p.Checks = c })
	return c
}

func wantOps(t *testing.T, what string, got []string, want ...string) {
	t.Helper()
	if !slices.Equal(got, append([]string{}, want...)) {
		t.Errorf("%s: asked %v, want %v", what, got, want)
	}
}

// The summary of a pull request in a list is that list's row and costs no request, nor more in
// the poll. Of one that nothing is known of it takes one request, and from then on one node in
// the poll's own.
func TestPullRequestSummary(t *testing.T) {
	w := newFollowWorld(t)
	var p PullRequest
	wantOps(t, "one of a list", w.asked(func() { p = w.summary(t, 1) }))
	if row := w.s.Snapshot().Dashboard.Authored[0]; !samePullRequestValue(p, row) || p.Revision == 0 || p.Revision != row.Revision {
		t.Errorf("summary = %+v, its row %+v", p, row)
	}
	plan := func() []string {
		p, _ := w.s.planPoll(w.s.config(), w.clk.now())
		return p.followed
	}
	if got := plan(); got != nil {
		t.Errorf("the poll asks by itself for %v, which its lists have", got)
	}

	wantOps(t, "an unknown one", w.asked(func() { p = w.summary(t, 9) }), "PullRequest")
	if p.Title != "PR 9" || p.Partial || p.Revision == 0 {
		t.Errorf("summary = %+v", p)
	}
	known := p.Revision
	wantOps(t, "the same again", w.asked(func() { w.summary(t, 9) }))
	if got := plan(); !slices.Equal(got, []string{"PR_x"}) {
		t.Errorf("the poll asks by itself for %v", got)
	}
	wantOps(t, "a poll in which nothing moved", pollOnce(t, w.s, w.f), "Poll")

	events, changes := bus.Subscribe[PullRequestUpdated](w.b, 64), bus.Subscribe[PullRequestChanged](w.b, 64)
	dash, branches := bus.Subscribe[DashboardUpdated](w.b, 64), bus.Subscribe[BranchPullRequestsUpdated](w.b, 64)
	w.g.edit("PR_x", func(p *PullRequest) { p.Title, p.HeadSHA, p.UpdatedAt = "Renamed", "pushed", w.t0.Add(time.Minute) })
	wantOps(t, "a poll after a push", pollOnce(t, w.s, w.f), "Poll", "PullRequestDetails")
	if n := drain(events); n == 0 {
		t.Error("nobody heard of the push")
	}
	wantOps(t, "after the push", w.asked(func() { p = w.summary(t, 9) }))
	if p.Title != "Renamed" || p.HeadSHA != "pushed" || p.Revision <= known {
		t.Errorf("summary = %+v, after the revision %d", p, known)
	}
	// It is in no list by being followed.
	if c, d, b := drain(changes), drain(dash), drain(branches); c+d+b != 0 {
		t.Errorf("%d changes, %d dashboards, %d branches were announced", c, d, b)
	}

	w.clk.advance(followLease + time.Second)
	if got := plan(); got != nil {
		t.Errorf("the poll still asks for %v, which nobody reads", got)
	}
	w.g.edit("PR_x", func(p *PullRequest) { p.Title, p.UpdatedAt = "Again", w.t0.Add(2*time.Minute) })
	wantOps(t, "a poll after the lease", pollOnce(t, w.s, w.f), "Poll")
	if n := drain(events); n != 0 {
		t.Errorf("%d events for nobody", n)
	}
}

// A poll soon follows the first read of a pull request that GitHub has not told of for long, and
// no other.
func TestFollowingBringsThePollForward(t *testing.T) {
	w := newFollowWorld(t)
	soon := func() bool {
		w.s.mu.Lock()
		defer w.s.mu.Unlock()
		return w.s.pollNext.Sub(w.clk.now()) <= pollDebounce
	}
	w.summary(t, 9)
	w.summary(t, 1)
	if soon() {
		t.Error("a poll is due though GitHub has just told of both")
	}
	w.clk.advance(followLease + time.Second)
	w.s.mu.Lock()
	w.s.pollNext = w.clk.now().Add(10 * time.Hour)
	w.s.mu.Unlock()
	w.summary(t, 9)
	if soon() {
		t.Error("a poll is due for what was told within the poll's own time")
	}
	w.clk.advance(2 * time.Hour)
	w.s.mu.Lock()
	w.s.pollNext = w.clk.now().Add(10 * time.Hour)
	w.s.mu.Unlock()
	polls := w.f.count("Poll")
	w.summary(t, 9)
	waitFor(t, "a poll", func() bool { return w.f.count("Poll") > polls })
}

// One that GitHub does not show any more keeps what is known of it, and the poll goes on.
func TestFollowedPullRequestGone(t *testing.T) {
	w := newFollowWorld(t)
	w.summary(t, 9)
	w.g.mu.Lock()
	delete(w.g.prs, "PR_x")
	w.g.mu.Unlock()
	wantOps(t, "a poll", pollOnce(t, w.s, w.f), "Poll")
	if p := w.summary(t, 9); p.Title != "PR 9" {
		t.Errorf("summary = %+v", p)
	}
	if _, err := w.s.PullRequestSummary(context.Background(), "o/r", 404); !errors.Is(err, ErrNotFound) {
		t.Errorf("an unknown one: %v", err)
	}
}

// The poll's document asks for at most as many as GitHub takes, the ones read last, and a split
// poll asks for them once.
func TestFollowedAreBounded(t *testing.T) {
	w := newFollowWorld(t)
	for n := 100; n < 100+followMax+5; n++ {
		w.s.records.observe(fullKey{}, readAnswer(fakePR(fmt.Sprintf("PR_%d", n), "o/r", n, w.t0), 1, w.clk.now()))
		w.clk.advance(time.Millisecond)
		w.summary(t, n)
	}
	plan, _ := w.s.planPoll(w.s.config(), w.clk.now())
	if len(plan.followed) != followMax || plan.followed[0] != "PR_204" || slices.Contains(plan.followed, "PR_104") {
		t.Fatalf("followed = %d, first %s", len(plan.followed), plan.followed[0])
	}
	asked := 0
	for _, part := range plan.parts() {
		_, vars, err := part.build()
		if err != nil {
			t.Fatal(err)
		}
		if vars[followedAlias] != nil {
			asked++
		}
	}
	if asked != 1 {
		t.Errorf("%d requests of a split poll ask for them, want 1", asked)
	}
}

// While checks run the fast poll brings them, also of a pull request with no detail open, and
// stops when they end or nothing changes for long.
func TestFastPollOfFollowed(t *testing.T) {
	w := newFollowWorld(t)
	hot := func() []string { return w.asked(func() { onWorker(t, w.s, w.s.hotPoll) }) }
	w.summary(t, 9)
	wantOps(t, "with its checks done", hot())

	w.pending(1)
	pollOnce(t, w.s, w.f)
	w.summary(t, 9)
	events := bus.Subscribe[PullRequestUpdated](w.b, 64)
	want := w.pending(2)
	wantOps(t, "while they run", hot(), "PullRequestHot")
	if n := drain(events); n != 1 {
		t.Errorf("%d events, want 1", n)
	}
	if p := w.summary(t, 9); p.Checks != want {
		t.Errorf("checks = %+v, want %+v", p.Checks, want)
	}
	for range int(DefaultHotQuiet/followLease) * 2 {
		w.clk.advance(followLease / 2)
		w.summary(t, 9)
	}
	wantOps(t, "when nothing changed for long", hot())
	w.pending(3)
	pollOnce(t, w.s, w.f)
	w.summary(t, 9)
	wantOps(t, "when it moves again", hot(), "PullRequestHot")
}

// Those whose detail somebody has open come first in the fast poll, which takes only so many.
func TestFastPollPrefersDetails(t *testing.T) {
	w := newFollowWorld(t)
	running := func(n int) PullRequest {
		p := fakePR(fmt.Sprintf("PR_%d", n), "o/r", n, w.t0)
		p.Checks = CheckRollup{State: RollupPending, Total: 1, Pending: 1}
		return p
	}
	open := running(50)
	w.s.putFull(fullKey{"o/r", 50}, FullPullRequest{PullRequest: open, FetchedAt: w.clk.now()})
	if _, err := w.s.FullPullRequest(context.Background(), "o/r", 50, false); err != nil {
		t.Fatal(err)
	}
	for n := 60; n < 60+2*maxHotPRs; n++ {
		w.clk.advance(time.Millisecond)
		w.s.records.observe(fullKey{}, readAnswer(running(n), 1, w.clk.now()))
		w.summary(t, n)
	}
	if ids := w.s.eligibleHotIDs(w.clk.now()); len(ids) != maxHotPRs || ids[0] != "PR_50" {
		t.Errorf("the fast poll asks for %v", ids)
	}
}

// Who follows the checks pays for the runs alone, and only when they moved.
func TestPullRequestChecks(t *testing.T) {
	w := newFollowWorld(t)
	want := w.pending(1)
	var d PullRequestDetail
	wantOps(t, "an unknown one", w.asked(func() { d = w.checks(t) }), "PullRequest")
	if d.PullRequest.Checks != want {
		t.Errorf("checks = %+v", d.PullRequest)
	}
	wantOps(t, "the same again", w.asked(func() { w.checks(t) }))

	events := bus.Subscribe[PullRequestUpdated](w.b, 64)
	want = w.pending(2)
	wantOps(t, "the fast poll", w.asked(func() { onWorker(t, w.s, w.s.hotPoll) }), "PullRequestHot")
	if n := drain(events); n != 1 {
		t.Errorf("%d events, want 1", n)
	}
	wantOps(t, "when the counts moved", w.asked(func() { d = w.checks(t) }), "Checks")
	if d.PullRequest.Checks != want || len(d.Checks) != 1 || d.Checks[0].Name != "ci-2-of-12" {
		t.Errorf("checks = %+v %+v", d.PullRequest.Checks, d.Checks)
	}

	// A comment is no news of the checks.
	w.g.edit("PR_x", func(p *PullRequest) { p.Comments, p.UpdatedAt = 5, w.t0.Add(time.Minute) })
	pollOnce(t, w.s, w.f)
	wantOps(t, "after a comment", w.asked(func() { w.checks(t) }))

	// While they run, counts do not tell all, so an old copy is read again.
	w.clk.advance(w.s.opts.DetailTTL)
	wantOps(t, "while they run", w.asked(func() { w.checks(t) }), "Checks")

	done := CheckRollup{State: RollupSuccess, Total: 12, Passed: 12}
	w.g.edit("PR_x", func(p *PullRequest) { p.Checks = done })
	pollOnce(t, w.s, w.f)
	wantOps(t, "when they are done", w.asked(func() { d = w.checks(t) }), "Checks")
	if d.PullRequest.Checks != done {
		t.Errorf("checks = %+v", d.PullRequest.Checks)
	}
	w.clk.advance(followLease / 2)
	pollOnce(t, w.s, w.f)
	wantOps(t, "done, and a poll says so", w.asked(func() { w.checks(t) }))
	w.clk.advance(confirmedMaxAge)
	wantOps(t, "done for long", w.asked(func() { w.checks(t) }), "Checks")

	// What GitHub does not answer is told beside what there is.
	w.g.edit("PR_x", func(p *PullRequest) { p.Checks = CheckRollup{State: RollupFailure, Total: 12, Passed: 11, Failed: 1} })
	pollOnce(t, w.s, w.f)
	w.g.failNext("Checks", errors.New("boom"))
	if d = w.checks(t); d.LastError == "" || d.PullRequest.Checks.State != RollupFailure || len(d.Checks) != 1 {
		t.Errorf("after a failure: %+v", d)
	}

	// After a push they are those of the new commit.
	w.g.edit("PR_x", func(p *PullRequest) { p.HeadSHA, p.UpdatedAt, p.Checks = "pushed", w.t0.Add(time.Hour), w.pendingOf(1) })
	pollOnce(t, w.s, w.f)
	wantOps(t, "after a push", w.asked(func() { d = w.checks(t) }), "Checks")
	if d.PullRequest.HeadSHA != "pushed" || d.Checks[0].Name != "ci-1-of-12" {
		t.Errorf("after a push: %+v", d)
	}

	// A commit that a force push took away has no checks to read.
	w.g.edit("PR_x", func(p *PullRequest) { p.HeadSHA = "forced" })
	w.clk.advance(confirmedMaxAge)
	wantOps(t, "after a force push that no poll saw", w.asked(func() { d = w.checks(t) }), "Checks", "PullRequest")
	if d.PullRequest.HeadSHA != "forced" {
		t.Errorf("after a force push: %+v", d.PullRequest)
	}
}

func (followWorld) pendingOf(passed int) CheckRollup {
	return CheckRollup{State: RollupPending, Total: 12, Passed: passed, Pending: 12 - passed}
}
