package gh

import (
	"context"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
)

// onWorker runs fn on s's worker, between its jobs, and waits for it.
func onWorker(t *testing.T, s *Store, fn func(context.Context)) {
	t.Helper()
	if _, err := submitFunc(context.Background(), s, "test", func(ctx context.Context) (struct{}, error) {
		fn(ctx)
		return struct{}{}, nil
	}); err != nil {
		t.Fatal(err)
	}
}

// fastPollWorld is a store whose one open pull request, o/r#1, is in the dashboard, in the
// project list and on a branch. It polls only when a test says so.
type fastPollWorld struct {
	g    *fakeGitHub
	f    *fakeRunner
	b    *bus.Bus
	s    *Store
	head string
}

func newFastPollWorld(t *testing.T, change ...func(*Options)) fastPollWorld {
	t.Helper()
	g, _ := changeDrivenWorld()
	w := fastPollWorld{g: g, f: &fakeRunner{}, b: bus.New(), head: g.prs["PR_a"].HeadRef}
	g.setBranch("o/r", w.head, "PR_a")
	g.sections[sectionProjectOpen] = []string{"PR_a"}
	w.f.setDoc(answerPullRequest(g))
	w.passed(1)
	w.s = startHotStore(t, w.f, w.b, func(o *Options) {
		o.HotPollInterval = time.Hour
		for _, fn := range change {
			fn(o)
		}
	})
	if err := w.s.Track("o/r"); err != nil {
		t.Fatal(err)
	}
	w.s.WatchProjects()
	if _, err := w.s.BranchPullRequests(context.Background(), "o/r", w.head); err != nil {
		t.Fatal(err)
	}
	pollOnce(t, w.s, w.f)
	return w
}

// passed has n of the twelve checks passed on GitHub.
func (w fastPollWorld) passed(n int) CheckRollup {
	c := CheckRollup{State: RollupPending, Total: 12, Passed: n, Pending: 12 - n}
	w.g.edit("PR_a", func(p *PullRequest) { p.Checks = c })
	return c
}

// One fast poll moves the checks of an open pull request. Whatever shows it says so at
// once, not only its detail: the dashboard, the project list, its branch and the reads of
// one pull request agree, and the dashboard's clients hear of it once. The next regular
// poll is the one that announces the change.
func TestAFastPollReachesEveryAnswer(t *testing.T) {
	ctx := context.Background()
	w := newFastPollWorld(t)
	s, f, head := w.s, w.f, w.head
	details := bus.Subscribe[PullRequestDetailUpdated](w.b, 64)
	dash := bus.Subscribe[DashboardUpdated](w.b, 64)
	branches := bus.Subscribe[BranchPullRequestsUpdated](w.b, 64)
	changes := bus.Subscribe[PullRequestChanged](w.b, 64)
	was := w.passed(1)
	if _, err := s.PullRequest(ctx, "o/r", 1); err != nil {
		t.Fatal(err)
	}
	if _, err := s.FullPullRequest(ctx, "o/r", 1, false); err != nil {
		t.Fatal(err)
	}

	agree := func(when string, want CheckRollup) {
		t.Helper()
		d, err := s.FullPullRequest(ctx, "o/r", 1, false)
		if err != nil {
			t.Fatal(err)
		}
		snap := s.Snapshot()
		branch, err := s.BranchPullRequests(ctx, "o/r", head)
		if err != nil {
			t.Fatal(err)
		}
		cached, _ := s.CachedPullRequest("o/r", 1)
		got := map[string]CheckRollup{"detail": d.PullRequest.Checks, "cached": cached.Checks}
		for name, list := range map[string][]PullRequest{
			"dashboard": snap.Dashboard.Authored, "projects": snap.Projects.Open.PullRequests, "branch": branch.PullRequests,
		} {
			if len(list) != 1 {
				t.Fatalf("%s: %s holds %d pull requests, want 1", when, name, len(list))
			}
			got[name] = list[0].Checks
		}
		for name, c := range got {
			if c != want {
				t.Errorf("%s: %s says %d of %d checks passed, want %d", when, name, c.Passed, c.Total, want.Passed)
			}
		}
	}
	agree("before", was)
	settleWorker(t, s)
	drain(details)
	drain(dash)
	drain(branches)
	drain(changes)

	now := w.passed(4)
	onWorker(t, s, s.hotPoll)
	if n := f.count("PullRequestHot"); n != 1 {
		t.Fatalf("%d fast polls, want 1", n)
	}
	if n := drain(dash); n != 1 {
		t.Errorf("%d DashboardUpdated for one fast poll, want 1", n)
	}
	if n, m := drain(details), drain(branches); n != 1 || m != 1 {
		t.Errorf("%d detail and %d branch events for one fast poll, want 1 of each", n, m)
	}
	if n := drain(changes); n != 0 {
		t.Errorf("the fast poll announced %d changes; that is the regular poll's to do", n)
	}
	agree("after one fast poll", now)
	if d, err := s.PullRequest(ctx, "o/r", 1); err != nil || d.PullRequest.Checks != now {
		t.Errorf("PullRequest says %+v, %v; want %+v", d.PullRequest.Checks, err, now)
	}
	settleWorker(t, s)
	drain(dash)

	pollOnce(t, s, f)
	evs := changedEvents(changes)
	if len(evs) != 1 || !evs[0].Has(ChangeChecks) || evs[0].Changes[0].OldChecks != was || evs[0].Changes[0].NewChecks != now {
		t.Errorf("the regular poll after it announced %+v, want the checks once, from %+v to %+v", evs, was, now)
	}
	if n := drain(dash); n != 0 {
		t.Errorf("%d DashboardUpdated although the rows showed it already", n)
	}
	pollOnce(t, s, f)
	if evs := changedEvents(changes); len(evs) != 0 {
		t.Errorf("announced again: %s", kinds(evs))
	}
}

// The daemon stops between the fast poll that saw the checks move and the regular one that
// would have announced it. The next one announces it, once.
func TestAChangeAFastPollSawIsAnnouncedAfterARestart(t *testing.T) {
	ctx := context.Background()
	db := openTestDB(t)
	w := newFastPollWorld(t, func(o *Options) { o.DB = db })
	if _, err := w.s.FullPullRequest(ctx, "o/r", 1, false); err != nil {
		t.Fatal(err)
	}
	now := w.passed(4)
	onWorker(t, w.s, w.s.hotPoll)
	if p, _ := w.s.CachedPullRequest("o/r", 1); p.Checks != now {
		t.Fatalf("after the fast poll: %+v", p.Checks)
	}

	again := startHotStore(t, w.f, w.b, func(o *Options) { o.DB, o.HotPollInterval = db, time.Hour })
	changes := bus.Subscribe[PullRequestChanged](w.b, 64)
	if err := again.Track("o/r"); err != nil {
		t.Fatal(err)
	}
	for _, want := range []int{1, 0} {
		pollOnce(t, again, w.f)
		evs := changedEvents(changes)
		if len(evs) != want || want == 1 && (!evs[0].Has(ChangeChecks) || evs[0].Changes[0].NewChecks != now) {
			t.Errorf("announced %s, want the checks in %d events", kinds(evs), want)
		}
	}
}

// A merge that a fast poll sees first wakes on the next regular poll, once, and the pull
// request then leaves the open list.
func TestAMergeAFastPollSawIsAnnouncedOnce(t *testing.T) {
	ctx := context.Background()
	w := newFastPollWorld(t)
	if _, err := w.s.FullPullRequest(ctx, "o/r", 1, false); err != nil {
		t.Fatal(err)
	}
	changes := bus.Subscribe[PullRequestChanged](w.b, 64)
	w.g.edit("PR_a", func(p *PullRequest) {
		p.State, p.UpdatedAt = PullRequestMerged, p.UpdatedAt.Add(time.Minute)
		p.MergedAt = p.UpdatedAt
	})
	onWorker(t, w.s, w.s.hotPoll)
	if p, _ := w.s.CachedPullRequest("o/r", 1); p.State != PullRequestMerged || drain(changes) != 0 {
		t.Fatalf("after the fast poll it is %s, or it was announced", p.State)
	}
	w.g.mu.Lock()
	w.g.sections[sectionAuthored], w.g.sections[sectionMerged] = nil, []string{"PR_a"}
	w.g.mu.Unlock()
	for _, want := range []int{1, 0} {
		pollOnce(t, w.s, w.f)
		evs := changedEvents(changes)
		if len(evs) != want || want == 1 && !evs[0].Has(ChangeMerged) {
			t.Errorf("announced %s, want the merge in %d events", kinds(evs), want)
		}
	}
	if d := w.s.Snapshot().Dashboard; len(d.Authored) != 0 || len(d.RecentlyMerged) != 1 {
		t.Errorf("open %v, merged %v", d.Authored, d.RecentlyMerged)
	}
}
