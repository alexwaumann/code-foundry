package daemon

import (
	"context"
	"maps"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/internal/store/notification"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

// reviewLink is a thread with a review link to acme/web#n, handed head at ghT0+d.
func reviewLink(id string, n int, head string, d time.Duration, mod ...func(*thread.Thread)) thread.Thread {
	th := thread.Thread{ID: id, LinkedPullRequests: []thread.LinkedPullRequest{{Slug: "Acme/web", Number: n, Source: thread.LinkManual,
		LinkedAt: ghT0, Role: thread.LinkReview, ReviewHeadSHA: head, ReviewedAt: ghT0.Add(d)}}}
	for _, m := range mod {
		m(&th)
	}
	return th
}

func archived(th *thread.Thread) { th.ArchivedAt = ghT0 }
func snoozed(th *thread.Thread)  { th.SnoozedUntil = ghT0.Add(time.Hour) }

// The review cards against the pull request's review threads, for each of the three
// review cards: requested, again (new commits), again (a dismissed review). Outcomes:
// "new" (Open PR + Review in new thread, no thread named), "same:<id>" (names it, Open PR
// + Re-review in same thread into it), "open:<id>" (names it, Open PR only), "gone" (not
// posted and withdrawn), "-" (the case does not apply to the card).
func TestGitHubNotificationReviewThreads(t *testing.T) {
	const head, old = "head1aaaaaaa", "old0000aaaaa"
	unknownHead := func(p *gh.PullRequest) { p.HeadSHA = "" }
	cards := []struct {
		name string
		dash func(...func(*gh.PullRequest)) gh.Dashboard
		key  string
	}{
		{"requested", func(m ...func(*gh.PullRequest)) gh.Dashboard {
			return dash([]gh.PullRequest{ghTestPR(1, m...)}, nil, nil, nil)
		}, key(1, ghReviewRequested)},
		{"again", func(m ...func(*gh.PullRequest)) gh.Dashboard {
			return dash(nil, []gh.PullRequest{ghTestPR(1, append([]func(*gh.PullRequest){withReviews(review(ghViewer, "APPROVED", old))}, m...)...)}, nil, nil)
		}, key(1, ghReviewAgain)},
		{"dismissed", func(m ...func(*gh.PullRequest)) gh.Dashboard {
			return dash(nil, []gh.PullRequest{ghTestPR(1, append([]func(*gh.PullRequest){withReviews(review(ghViewer, "DISMISSED", head))}, m...)...)}, nil, nil)
		}, key(1, ghReviewAgain)},
	}
	for _, tt := range []struct {
		name    string
		threads []thread.Thread
		pr      []func(*gh.PullRequest)
		want    [3]string // requested, again, dismissed
	}{
		{"no review thread", nil, nil, [3]string{"new", "new", "new"}},
		{"review thread on an older head", []thread.Thread{reviewLink("s-1", 1, old, 0)}, nil, [3]string{"same:s-1", "same:s-1", "same:s-1"}},
		{"review thread on this head", []thread.Thread{reviewLink("s-1", 1, head, 0)}, nil, [3]string{"gone", "gone", "open:s-1"}},
		{"recorded head in another case", []thread.Thread{reviewLink("s-1", 1, strings.ToUpper(head), 0)}, nil, [3]string{"gone", "gone", "open:s-1"}},
		{"review thread with no recorded head", []thread.Thread{reviewLink("s-1", 1, "", 0)}, nil, [3]string{"same:s-1", "same:s-1", "same:s-1"}},
		{"archived review thread on an older head", []thread.Thread{reviewLink("s-1", 1, old, 0, archived)}, nil, [3]string{"new", "new", "new"}},
		{"archived review thread on this head", []thread.Thread{reviewLink("s-1", 1, head, 0, archived)}, nil, [3]string{"new", "new", "new"}},
		{"snoozed review thread on an older head", []thread.Thread{reviewLink("s-1", 1, old, 0, snoozed)}, nil, [3]string{"same:s-1", "same:s-1", "same:s-1"}},
		{"snoozed review thread on this head", []thread.Thread{reviewLink("s-1", 1, head, 0, snoozed)}, nil, [3]string{"gone", "gone", "open:s-1"}},
		{"two on older heads: the latest hand-off", []thread.Thread{reviewLink("s-1", 1, old, 0), reviewLink("s-2", 1, old, time.Hour)}, nil,
			[3]string{"same:s-2", "same:s-2", "same:s-2"}},
		{"two, the earlier one on this head: any on this head covers it", []thread.Thread{reviewLink("s-1", 1, head, 0), reviewLink("s-2", 1, old, time.Hour)}, nil,
			[3]string{"gone", "gone", "open:s-1"}},
		{"a review thread of another pull request", []thread.Thread{reviewLink("s-1", 2, head, 0)}, nil, [3]string{"new", "new", "new"}},
		{"a plain link is no review thread", []thread.Thread{{ID: "s-1", LinkedPullRequests: []thread.LinkedPullRequest{{Slug: "acme/web", Number: 1, Source: thread.LinkClaude, LinkedAt: ghT0}}}}, nil,
			[3]string{"new", "new", "new"}},
		// An unknown head never counts as taken; a stale review needs a known head.
		{"unknown head", []thread.Thread{reviewLink("s-1", 1, head, 0)}, []func(*gh.PullRequest){unknownHead}, [3]string{"same:s-1", "-", "same:s-1"}},
	} {
		for i, c := range cards {
			want := tt.want[i]
			if want == "-" {
				continue
			}
			t.Run(tt.name+"/"+c.name, func(t *testing.T) {
				in := ghIn(c.dash(tt.pr...))
				in.Reviews = reviewThreads(&thread.Snapshot{Threads: tt.threads})
				in.Threads = pickLinkedThreads(&thread.Snapshot{Threads: tt.threads})
				plan := planGitHubNotifications(in)
				var got *notification.Post
				for _, p := range plan.Posts {
					if p.Key == c.key {
						got = &p
					}
				}
				if want == "gone" {
					if got != nil || !plan.Withdraw(c.key) {
						t.Errorf("posted %v, withdraw %v; want gone", got != nil, plan.Withdraw(c.key))
					}
					return
				}
				if got == nil {
					t.Fatalf("no card, want %s", want)
				}
				if plan.Withdraw(c.key) {
					t.Error("a posted card withdrawn")
				}
				var labels []string
				for _, a := range got.Actions {
					labels = append(labels, a.Label)
				}
				kind, id, _ := strings.Cut(want, ":")
				wantArgs := map[string]string{"repo-slug": "Acme/web", "number": "1", "kind": "review-request"}
				switch kind {
				case "new":
					wantArgs["no-clone"] = "true"
					if got.ThreadID != "" || !slices.Equal(labels, []string{"Open PR", "Review in new thread"}) {
						t.Errorf("thread %q, labels %v; want none and a new thread", got.ThreadID, labels)
					}
				case "same":
					wantArgs["thread"] = id
					if got.ThreadID != id || !slices.Equal(labels, []string{"Open PR", "Re-review in same thread"}) {
						t.Errorf("thread %q, labels %v; want %s and a re-review", got.ThreadID, labels, id)
					}
				case "open":
					if got.ThreadID != id || !slices.Equal(labels, []string{"Open PR"}) {
						t.Errorf("thread %q, labels %v; want %s and Open PR only", got.ThreadID, labels, id)
					}
				}
				if len(got.Actions) == 2 {
					if a := got.Actions[1]; a.Kind != notification.KindCommand || a.Command != "pr.task" || !maps.Equal(a.Args, wantArgs) {
						t.Errorf("review action %+v, want pr.task %v", a.Action, wantArgs)
					}
				}
			})
		}
	}
}

// The author cards never send to a review thread: the thread reviewing the pull request
// is not the one fixing it.
func TestGitHubNotificationAuthorCardsSkipReviewThreads(t *testing.T) {
	cr := withReviews(review("dana-k", "CHANGES_REQUESTED", "head1aaaaaaa"))
	conflicting := func(p *gh.PullRequest) { p.Mergeable = gh.MergeableConflicting }
	for _, tt := range []struct {
		name    string
		threads []thread.Thread
		want    string
	}{
		{"only a review thread: a new thread", []thread.Thread{reviewLink("s-rev", 4, "head1aaaaaaa", 0)}, ""},
		{"a review thread and a linked one: the linked one",
			[]thread.Thread{reviewLink("s-rev", 4, "old", time.Hour), {ID: "s-fix", LinkedPullRequests: []thread.LinkedPullRequest{{Slug: "acme/web", Number: 4, Source: thread.LinkClaude, LinkedAt: ghT0}}}}, "s-fix"},
	} {
		in := ghIn(dash(nil, nil, []gh.PullRequest{ghTestPR(4, cr, conflicting)}, nil))
		snap := &thread.Snapshot{Threads: tt.threads}
		in.Threads, in.Reviews = pickLinkedThreads(snap), reviewThreads(snap)
		for _, k := range []string{key(4, ghChangesRequested), key(4, ghConflict)} {
			p := postFor(t, in, k)
			labels := []string{p.Actions[0].Label, p.Actions[1].Label}
			wantLabel := "Fix in a thread"
			if tt.want != "" {
				wantLabel = "Send to thread"
			}
			if p.ThreadID != tt.want || labels[1] != wantLabel {
				t.Errorf("%s %s: thread %q, labels %v", tt.name, k, p.ThreadID, labels)
			}
		}
	}
}

// Dismissal through the real store: a dismissed "Review again" comes back on the next
// push (the head is in its body), also while it offers a re-review in the review thread;
// a dismissed "Review requested" with no review thread stays gone while the request
// stands, pushes or not.
func TestGitHubNotificationsReviewDismissalAcrossPushes(t *testing.T) {
	w := newGhWorld(t)
	ctx := context.Background()
	stale := withReviews(review(ghViewer, "APPROVED", "old0000"))
	pushed := func(sha string) func(*gh.PullRequest) { return func(p *gh.PullRequest) { p.HeadSHA = sha } }
	dismiss := func(k string) {
		t.Helper()
		if _, err := w.notes.Dismiss(ctx, w.want(k, notification.StatusShown).ID); err != nil {
			t.Fatal(err)
		}
	}
	// Review again offering a re-review in s-1, which reviewed an older head.
	w.threads = &thread.Snapshot{Threads: []thread.Thread{reviewLink("s-1", 2, "old0000", 0)}}
	w.eval(dash([]gh.PullRequest{ghTestPR(1)}, []gh.PullRequest{ghTestPR(2, stale)}, nil, nil))
	if n := w.want(key(2, ghReviewAgain), notification.StatusShown); n.ThreadID != "s-1" || n.Actions[1].Label != "Re-review in same thread" {
		t.Fatalf("again: %+v", n)
	}
	dismiss(key(1, ghReviewRequested))
	dismiss(key(2, ghReviewAgain))
	for _, sha := range []string{"head2bbbbbbb", "head3ccccccc"} {
		w.eval(dash([]gh.PullRequest{ghTestPR(1, pushed(sha))}, []gh.PullRequest{ghTestPR(2, stale, pushed(sha))}, nil, nil))
		w.want(key(1, ghReviewRequested), notification.StatusDismissed)
		w.want(key(2, ghReviewAgain), notification.StatusShown)
		dismiss(key(2, ghReviewAgain))
	}
	// s-1 takes the push: the dismissed card is withdrawn by nothing (it is not active),
	// and stays dismissed; the next push brings it back.
	w.threads = &thread.Snapshot{Threads: []thread.Thread{reviewLink("s-1", 2, "head3ccccccc", time.Hour)}}
	w.eval(dash([]gh.PullRequest{ghTestPR(1, pushed("head3ccccccc"))}, []gh.PullRequest{ghTestPR(2, stale, pushed("head3ccccccc"))}, nil, nil))
	w.want(key(2, ghReviewAgain), notification.StatusDismissed)
	w.eval(dash([]gh.PullRequest{ghTestPR(1, pushed("head4dddddddd"))}, []gh.PullRequest{ghTestPR(2, stale, pushed("head4dddddddd"))}, nil, nil))
	w.want(key(2, ghReviewAgain), notification.StatusShown)
}

// An active review card goes once a review thread takes the push, and comes back as a
// re-review in that thread when the head moves on.
func TestGitHubNotificationsReviewTaken(t *testing.T) {
	w := newGhWorld(t)
	pr := func(sha string) gh.Dashboard {
		return dash([]gh.PullRequest{ghTestPR(1, func(p *gh.PullRequest) { p.HeadSHA = sha })}, nil, nil, nil)
	}
	w.eval(pr("head1aaaaaaa"))
	if n := w.want(key(1, ghReviewRequested), notification.StatusShown); n.Actions[1].Label != "Review in new thread" {
		t.Fatalf("new: %+v", n)
	}
	w.threads = &thread.Snapshot{Threads: []thread.Thread{reviewLink("s-1", 1, "head1aaaaaaa", 0)}}
	w.eval(pr("head1aaaaaaa"))
	w.want(key(1, ghReviewRequested), notification.StatusWithdrawn)
	w.eval(pr("head2bbbbbbb"))
	if n := w.want(key(1, ghReviewRequested), notification.StatusShown); n.ThreadID != "s-1" || n.Actions[1].Label != "Re-review in same thread" {
		t.Fatalf("re-review: %+v", n)
	}
	// Archiving the review thread: back to a new thread.
	w.threads = &thread.Snapshot{Threads: []thread.Thread{reviewLink("s-1", 1, "head1aaaaaaa", 0, archived)}}
	w.eval(pr("head2bbbbbbb"))
	if n := w.want(key(1, ghReviewRequested), notification.StatusShown); n.ThreadID != "" || n.Actions[1].Label != "Review in new thread" {
		t.Fatalf("archived: %+v", n)
	}
}
