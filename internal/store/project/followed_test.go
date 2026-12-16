package project

import (
	"context"
	"fmt"
	"path/filepath"
	"testing"
	"time"
)

// However many are followed, they cost no more than the limit's worth at the live interval,
// or than they would if nobody followed them.
func TestPaceOfFollowed(t *testing.T) {
	poll := tier{live: 5 * time.Minute, idle: 15 * time.Minute}
	const limit = 50
	for _, tt := range []struct {
		live, followed bool
		n              int
		want           time.Duration
	}{
		{live: false, followed: false, n: 0, want: 15 * time.Minute},
		{live: false, followed: false, n: 1000, want: 15 * time.Minute},
		{live: true, followed: true, n: 1000, want: 5 * time.Minute},
		{followed: true, n: 1, want: 5 * time.Minute},
		{followed: true, n: 50, want: 5 * time.Minute},
		{followed: true, n: 100, want: 10 * time.Minute},
		{followed: true, n: 1000, want: 15 * time.Minute},
	} {
		if got := poll.pace(tt.live, tt.followed, tt.n, limit); got != tt.want {
			t.Errorf("live %v, followed %v of %d: every %v, want %v", tt.live, tt.followed, tt.n, got, tt.want)
		}
	}
}

// A followed worktree is polled as a live one for as long as somebody follows it, and so is
// its project. That makes neither of them live, which would have it pulled.
func TestFollowCheckout(t *testing.T) {
	f := newFixture(t)
	a, b := filepath.Join(f.base, "a"), filepath.Join(f.base, "b")
	git(t, f.project, "worktree", "add", "-q", "-b", "a", a, "main")
	git(t, f.project, "worktree", "add", "-q", "-b", "b", b, "main")
	t0 := time.Date(2026, 12, 16, 9, 0, 0, 0, time.UTC)
	clk := &testClock{t: t0}
	dr := &dirRunner{next: ExecRunner{}, n: map[[2]string]int{}}
	h := startHarness(t, "", Options{Runner: dr, Now: clk.Now, TreeDebounce: 3 * time.Second, ActiveTreeDebounce: time.Second})
	g := h.store
	p, err := g.Register(context.Background(), f.project)
	if err != nil {
		t.Fatal(err)
	}
	h.settle()
	poll := tier{live: 5 * time.Minute, idle: 15 * time.Minute}
	s := newWtPollSched(poll, clk.Now())
	round := func(at time.Duration, wantA, wantB int) {
		t.Helper()
		clk.advance(t0.Add(at).Sub(clk.Now()))
		beforeA, beforeB := dr.count("status", a), dr.count("status", b)
		g.pollWorktrees(s, clk.Now())
		h.settle()
		if gotA, gotB := dr.count("status", a)-beforeA, dr.count("status", b)-beforeB; gotA != wantA || gotB != wantB {
			t.Errorf("round at +%v: %d statuses of a and %d of b, want %d and %d", at, gotA, gotB, wantA, wantB)
		}
	}
	key := jobKey{kind: jobStatus, projectID: p.ID, path: a}

	select { // from the registration
	case <-g.pollNudge:
	default:
	}
	first, second := g.FollowCheckout(p.ID, a), g.FollowCheckout(p.ID, a)
	select {
	case <-g.pollNudge:
	default:
		t.Error("nobody looks whether a worktree that somebody follows now is out of date")
	}
	if g.worktreeActive(p.ID, a) || g.projectLive(p.ID, clk.Now()) {
		t.Error("a followed worktree is live")
	}
	if g.treeWindow(key) != time.Second || g.eventPrio(key) != prioHigh {
		t.Errorf("its edits wait %v, at priority %v", g.treeWindow(key), g.eventPrio(key))
	}
	if got := g.projectPace(poll, clk.Now())(p.ID); got != poll.live {
		t.Errorf("its project is fetched every %v", got)
	}
	round(5*time.Minute, 1, 0)
	first()
	first() // again is nothing
	round(10*time.Minute, 1, 0)

	// With many more, as long as it takes to get through them at the same cost.
	var others []func()
	for i := range 2*followedCheckouts - 1 {
		others = append(others, g.FollowCheckout("other", fmt.Sprint(i)))
	}
	round(16*time.Minute, 0, 1)
	round(20*time.Minute, 1, 0)
	for _, release := range others {
		release()
	}

	second()
	if g.treeWindow(key) != 3*time.Second || g.eventPrio(key) != prioLow || g.projectPace(poll, clk.Now())(p.ID) != poll.idle || len(g.followed.n) != 0 {
		t.Error("it is followed after the last one has left")
	}
	round(30*time.Minute, 0, 0)
	round(35*time.Minute, 1, 1)
}
