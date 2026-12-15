package thread

import (
	"errors"
	"fmt"
	"slices"
	"sync/atomic"
	"testing"
	"time"
)

// reviewFacts renders links as "#n source [review head]".
func reviewFacts(links []LinkedPullRequest) []string {
	var out []string
	for _, l := range links {
		s := fmt.Sprintf("#%d %s", l.Number, l.Source)
		if l.Role == LinkReview {
			s += " review " + l.ReviewHeadSHA
		} else if l.ReviewHeadSHA != "" || !l.ReviewedAt.IsZero() {
			s += " (stray review fields)"
		}
		out = append(out, s)
	}
	return out
}

// TestLinkReviewPullRequest: linking as a review makes the link when the thread has
// none (manual), marks one it has whatever its source (a branch or child row becomes
// manual, as a link by hand does), and records the head and the time; it publishes; the
// creator's copy carries no role; it all survives a restart.
func TestLinkReviewPullRequest(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name  string
		setup func(e *env, c string) // what c has before the review
		want  string                 // c's one link after it
	}{
		{"new link", func(*env, string) {}, "#5 manual review sha1"},
		{"over a claude link", func(e *env, c string) { e.m.linkPullRequests(c, childLinks(5)) }, "#5 claude review sha1"},
		{"over a manual link", func(e *env, c string) {
			if _, _, _, err := e.m.LinkPullRequest(e.ctx(), c, "o/r#5"); err != nil {
				e.t.Fatal(err)
			}
		}, "#5 manual review sha1"},
		{"over an unsettled branch link", func(e *env, c string) { e.m.LinkBranchPullRequests(c, childLinks(5)) }, "#5 manual review sha1"},
		{"over a settled branch link", func(e *env, c string) {
			l := childLink(5)
			l.Head = "feat"
			e.m.LinkBranchPullRequests(c, []LinkedPullRequest{l})
		}, "#5 manual review sha1"},
		{"over a child copy", func(e *env, c string) {
			kid := e.connected(CreateOptions{Name: "k", CreatedBy: c})
			e.m.linkPullRequests(kid.ID, childLinks(5))
		}, "#5 manual review sha1"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			var clock atomic.Int64
			clock.Store(time.UnixMilli(1_000_000).UnixNano())
			e := newEnv(t, func(o *Options) { o.Now = func() time.Time { return time.Unix(0, clock.Load()) } })
			ids, _ := lineage(e, [][2]string{{"p", ""}, {"c", "p"}})
			c, p := ids["c"], ids["p"]
			tt.setup(e, c)
			hadLink := len(e.m.Snapshot().Threads[1].LinkedPullRequests) > 0
			drainEvents(e)

			clock.Store(time.UnixMilli(2_000_000).UnixNano())
			s, l, linked, err := e.m.LinkReviewPullRequest(e.ctx(), c, "https://github.com/o/r/pull/5", "sha1")
			if err != nil || linked == hadLink || l.Role != LinkReview || l.ReviewHeadSHA != "sha1" || !l.ReviewedAt.Equal(time.UnixMilli(2_000_000)) {
				t.Fatalf("review: %+v linked=%t %v", l, linked, err)
			}
			if got := reviewFacts(s.LinkedPullRequests); !slices.Equal(got, []string{tt.want}) {
				t.Errorf("c links = %q; want [%q]", got, tt.want)
			}
			if n := drainEvents(e); n == 0 {
				t.Error("a review published nothing")
			}
			check := func(when string) {
				t.Helper()
				for id, w := range map[string]string{c: tt.want, p: "#5 child"} {
					got, err := e.m.Get(e.ctx(), id)
					if err != nil {
						t.Fatal(err)
					}
					if facts := reviewFacts(got.LinkedPullRequests); !slices.Equal(facts, []string{w}) {
						t.Errorf("%s: %s links = %q; want [%q]", when, id, facts, w)
					}
					if id == c && !got.LinkedPullRequests[0].ReviewedAt.Equal(time.UnixMilli(2_000_000)) {
						t.Errorf("%s: reviewed at %v", when, got.LinkedPullRequests[0].ReviewedAt)
					}
				}
			}
			check("live")
			e.restart()
			check("after restart")
		})
	}
}

// TestLinkReviewAgain: a second hand-off records the new head and time and publishes; a
// hand-off without a head keeps the recorded one; marking does not change the link's
// first-seen time.
func TestLinkReviewAgain(t *testing.T) {
	t.Parallel()
	var clock atomic.Int64
	clock.Store(time.UnixMilli(1_000_000).UnixNano())
	e := newEnv(t, func(o *Options) { o.Now = func() time.Time { return time.Unix(0, clock.Load()) } })
	s := e.connected(CreateOptions{Name: "t"})
	if _, _, _, err := e.m.LinkReviewPullRequest(e.ctx(), s.ID, "o/r#5", "old"); err != nil {
		t.Fatal(err)
	}
	drainEvents(e)
	steps := []struct {
		at   int64
		head string
		want string
	}{
		{2_000_000, "new", "new"},
		{3_000_000, "", "new"},
		{4_000_000, "  newer ", "newer"},
	}
	for _, st := range steps {
		clock.Store(time.UnixMilli(st.at).UnixNano())
		_, l, linked, err := e.m.LinkReviewPullRequest(e.ctx(), s.ID, "O/R#5", st.head)
		if err != nil || linked || l.ReviewHeadSHA != st.want || !l.ReviewedAt.Equal(time.UnixMilli(st.at)) || !l.LinkedAt.Equal(time.UnixMilli(1_000_000)) {
			t.Errorf("head %q: %+v linked=%t %v; want head %q at %d", st.head, l, linked, err, st.want, st.at)
		}
		if n := drainEvents(e); n == 0 {
			t.Errorf("head %q published nothing", st.head)
		}
	}
	e.restart()
	got, err := e.m.Get(e.ctx(), s.ID)
	if err != nil {
		t.Fatal(err)
	}
	if l := got.LinkedPullRequests[0]; l.ReviewHeadSHA != "newer" || !l.ReviewedAt.Equal(time.UnixMilli(4_000_000)) {
		t.Errorf("after restart: %+v", l)
	}
	if _, _, _, err := e.m.LinkReviewPullRequest(e.ctx(), s.ID, "not a pr", "x"); !errors.Is(err, ErrInvalidArgument) {
		t.Errorf("bad ref: %v; want ErrInvalidArgument", err)
	}
	if _, _, _, err := e.m.LinkReviewPullRequest(e.ctx(), "s-nope", "o/r#5", "x"); !errors.Is(err, ErrNotFound) {
		t.Errorf("unknown thread: %v; want ErrNotFound", err)
	}
}

// TestReviewLinkSurvivesBranchSettle: a review over an unsettled branch link is dropped
// neither by the default-branch settle nor by a member's removal, and so the creator's
// copy of it stays too; the plain branch link beside it goes, with its copy.
func TestReviewLinkSurvivesBranchSettle(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	ids, _ := lineage(e, [][2]string{{"p", ""}, {"c", "p"}})
	c, p := ids["c"], ids["p"]
	e.m.LinkBranchPullRequests(c, childLinks(5, 6))
	if _, _, _, err := e.m.LinkReviewPullRequest(e.ctx(), c, "o/r#5", "sha1"); err != nil {
		t.Fatal(err)
	}
	e.restart()
	drop := []string{"https://github.com/o/r/pull/5", "https://github.com/o/r/pull/6"}
	if n := e.m.SettleBranchLinks(c, nil, drop); n != 2 {
		t.Errorf("settle removed %d rows; want #6 on c and its copy on p", n)
	}
	for id, w := range map[string][]string{c: {"#5 manual review sha1"}, p: {"#5 child"}} {
		got, err := e.m.Get(e.ctx(), id)
		if err != nil {
			t.Fatal(err)
		}
		if facts := reviewFacts(got.LinkedPullRequests); !slices.Equal(facts, w) {
			t.Errorf("%s links = %q; want %q", id, facts, w)
		}
		if id == c {
			if kept, _ := dropBranchLinks(got.LinkedPullRequests, "o/r", nil); len(kept) != 1 {
				t.Errorf("a member's removal drops the review: %+v", kept)
			}
		}
	}
}

// TestLoadLinksIgnoresReviewOnChildRow: a review row under a child copy (never written
// by the store) is not read as a review: the copy carries no role.
func TestLoadLinksIgnoresReviewOnChildRow(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	s := e.connected(CreateOptions{Name: "t"})
	l := childLink(1)
	l.Source, l.ViaThreadID = LinkChild, "s-x"
	if err := saveLinks(e.ctx(), e.m.opts.DB, s.ID, []LinkedPullRequest{l}); err != nil {
		t.Fatal(err)
	}
	l.ReviewHeadSHA, l.ReviewedAt = "sha", time.UnixMilli(5)
	if err := saveReview(e.ctx(), e.m.opts.DB, s.ID, l); err != nil {
		t.Fatal(err)
	}
	e.restart()
	got, err := e.m.Get(e.ctx(), s.ID)
	if err != nil {
		t.Fatal(err)
	}
	if facts := reviewFacts(got.LinkedPullRequests); !slices.Equal(facts, []string{"#1 child"}) {
		t.Errorf("links = %q; want the child row without a review", facts)
	}
}
