package thread

import (
	"slices"
	"testing"
)

// reviewHeadOf is thread id's recorded review head of acme/web#7, "-" with no review link.
func reviewHeadOf(e *env, id string) string {
	e.t.Helper()
	th, err := e.m.Get(e.ctx(), id)
	if err != nil {
		e.t.Fatal(err)
	}
	for _, l := range th.LinkedPullRequests {
		if l.Number == 7 && l.Role == LinkReview {
			return l.ReviewHeadSHA
		}
	}
	return "-"
}

func pushedEvent(old, new string) PullRequestEvent {
	ev := prEvent(passed4, PullRequestChange{Kind: PRChangeHeadPushed, OldHeadSHA: old, NewHeadSHA: new})
	ev.PullRequest.HeadSHA = new
	return ev
}

// A review thread subscribed to its pull request's pushes takes each push it is woken
// for: the wake records the new head on its review link. A subscriber without a review
// link gets the wake and no link; another condition records nothing.
func TestHeadPushedWakeTakesTheReviewPush(t *testing.T) {
	t.Parallel()
	const target = "acme/web#7"
	prs := newFakePRs()
	e := newEnv(t, prs.opts)
	reviewer, plain, checks := e.stopped("reviewer"), e.stopped("plain"), e.stopped("checks")
	for _, id := range []string{reviewer.ID, checks.ID} {
		if _, _, _, err := e.m.LinkReviewPullRequest(e.ctx(), id, target, "head1aaaaaaa"); err != nil {
			t.Fatal(err)
		}
	}
	for id, c := range map[string]Condition{reviewer.ID: CondHeadPushed, plain.ID: CondHeadPushed, checks.ID: CondChecksDone} {
		if _, err := e.m.Subscribe(e.ctx(), SubscribeOptions{SubscriberID: id, TargetPullRequest: target, Condition: c, Repeat: true}); err != nil {
			t.Fatal(err)
		}
	}
	e.m.PullRequestChanged(pushedEvent("head1aaaaaaa", "head2bbbbbbb"))
	e.waitItems(reviewer.ID, "the push wake", func(items []Item) bool { return len(wakes(items)) == 1 })
	e.waitItems(plain.ID, "the push wake", func(items []Item) bool { return len(wakes(items)) == 1 })
	e.waitFor(reviewer.ID, "the pushed head recorded", func(th Thread) bool {
		return slices.ContainsFunc(th.LinkedPullRequests, func(l LinkedPullRequest) bool { return l.Role == LinkReview && l.ReviewHeadSHA == "head2bbbbbbb" })
	})
	if got := reviewHeadOf(e, plain.ID); got != "-" {
		t.Errorf("a subscriber with no review link got one: %q", got)
	}
	if got := reviewHeadOf(e, checks.ID); got != "head1aaaaaaa" {
		t.Errorf("a checks_done subscriber's head = %q, want it untouched", got)
	}
}

// A head_pushed wake the limit drops records nothing: the push was not taken.
func TestHeadPushedWakeDroppedRecordsNothing(t *testing.T) {
	t.Parallel()
	const target = "acme/web#7"
	prs := newFakePRs()
	e, parent := limited(t, prs, newTestClock())
	if _, _, _, err := e.m.LinkReviewPullRequest(e.ctx(), parent.ID, target, "head1aaaaaaa"); err != nil {
		t.Fatal(err)
	}
	if _, err := e.m.Subscribe(e.ctx(), SubscribeOptions{SubscriberID: parent.ID, TargetPullRequest: target, Condition: CondHeadPushed, Repeat: true}); err != nil {
		t.Fatal(err)
	}
	spend(e, parent)
	// Dropped at the fire (fireLocked queues nothing), so nothing runs later.
	e.m.PullRequestChanged(pushedEvent("head1aaaaaaa", "head2bbbbbbb"))
	if got := reviewHeadOf(e, parent.ID); got != "head1aaaaaaa" {
		t.Errorf("head after a dropped wake = %q, want head1aaaaaaa", got)
	}
}
