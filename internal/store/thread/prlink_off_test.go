package thread

import (
	"errors"
	"slices"
	"testing"
)

// A link taken off by hand stays off whatever linked it, also after a restart, until it is
// linked by hand or handed to the thread as a review. The creator keeps the copy it had.
func TestUnlinkPullRequestStaysOff(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	ids, names := lineage(e, [][2]string{{"p", ""}, {"c", "p"}, {"g", "c"}})
	c, g := ids["c"], ids["g"]
	e.m.linkPullRequests(c, childLinks(1, 2))
	drainEvents(e)

	links := func(n string) []string {
		t.Helper()
		got, err := e.m.Get(e.ctx(), ids[n])
		if err != nil {
			t.Fatal(err)
		}
		return linkSources(got.LinkedPullRequests, names)
	}
	s, had, err := e.m.UnlinkPullRequest(e.ctx(), c, "https://github.com/O/R/pull/1")
	if err != nil || !had || len(s.LinkedPullRequests) != 1 {
		t.Fatalf("unlink #1: had=%t %v %+v", had, err, s.LinkedPullRequests)
	}
	if n := drainEvents(e); n == 0 {
		t.Error("taking a link off published nothing")
	}
	// Claude's record, the branch, and a child bring it back each in their own way.
	e.m.linkPullRequests(c, childLinks(1))
	l := childLink(1)
	l.Head = "cf/x"
	e.m.LinkBranchPullRequests(c, []LinkedPullRequest{l})
	e.m.linkPullRequests(g, childLinks(1))
	for _, when := range []string{"live", "after restart"} {
		if when != "live" {
			e.restart()
		}
		if got := links("c"); !slices.Equal(got, []string{"#2 claude"}) {
			t.Errorf("%s: c links %q, want only #2", when, got)
		}
		if got := links("p"); !slices.Equal(got, []string{"#1 child c", "#2 child c"}) {
			t.Errorf("%s: p links %q: it keeps its copy", when, got)
		}
	}
	if _, had, err := e.m.UnlinkPullRequest(e.ctx(), c, "o/r#1"); err != nil || had {
		t.Errorf("again: had=%t %v; want a quiet success", had, err)
	}
	// One the thread never had is kept off too.
	if _, had, err := e.m.UnlinkPullRequest(e.ctx(), c, "o/r#3"); err != nil || had {
		t.Errorf("#3: had=%t %v", had, err)
	}
	e.m.linkPullRequests(c, childLinks(3))
	if got := links("c"); !slices.Equal(got, []string{"#2 claude"}) {
		t.Errorf("c links %q after #3 came", got)
	}

	// By hand it comes back, and stays.
	if _, _, linked, err := e.m.LinkPullRequest(e.ctx(), c, "o/r#1"); err != nil || !linked {
		t.Fatalf("link #1 by hand: linked=%t %v", linked, err)
	}
	if _, _, linked, err := e.m.LinkReviewPullRequest(e.ctx(), c, "o/r#3", ""); err != nil || !linked {
		t.Fatalf("review #3: linked=%t %v", linked, err)
	}
	e.restart()
	if got := links("c"); !slices.Equal(got, []string{"#2 claude", "#1 manual", "#3 manual"}) {
		t.Errorf("c links %q, want #1 and #3 back", got)
	}

	for _, bad := range []string{"https://github.com/o/r/issues/3", "not a pr"} {
		if _, _, err := e.m.UnlinkPullRequest(e.ctx(), c, bad); !errors.Is(err, ErrInvalidArgument) {
			t.Errorf("unlink %q: %v; want ErrInvalidArgument", bad, err)
		}
	}
	if _, _, err := e.m.UnlinkPullRequest(e.ctx(), "s-nope", "o/r#1"); !errors.Is(err, ErrNotFound) {
		t.Errorf("unknown thread: %v; want ErrNotFound", err)
	}
}
