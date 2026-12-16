package gh

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"
	"time"
)

// Somebody undoes on GitHub what was done here, before any answer told of it: GitHub's
// searches do not have the closed pull request any more, so nothing would. The next read
// shows what GitHub has, and so does the next poll.
func TestAnOwnWriteUndoneOnGitHub(t *testing.T) {
	ctx := context.Background()
	for _, tc := range []struct {
		name   string
		number int
		write  func(*Store) error
		undo   func(*PullRequest)
		undone func(PullRequest) bool
	}{
		{"closed here, reopened there", 1,
			func(s *Store) error { _, err := s.SetPullRequestClosed(ctx, "o/r", 1, true); return err },
			func(p *PullRequest) { p.State = PullRequestOpen },
			func(p PullRequest) bool { return p.State == PullRequestOpen }},
		{"a draft here, ready there", 1,
			func(s *Store) error { _, err := s.SetPullRequestDraft(ctx, "o/r", 1, true); return err },
			func(p *PullRequest) { p.Draft, p.MergeStateStatus = false, "BLOCKED" },
			func(p PullRequest) bool { return !p.Draft }},
		{"approved here, changes requested there", 2,
			func(s *Store) error {
				_, err := s.SubmitPullRequestReview(ctx, "o/r", 2, ReviewSubmission{Event: ReviewEventApprove})
				return err
			},
			func(p *PullRequest) { p.ReviewDecision = ReviewChangesRequested },
			func(p PullRequest) bool { return p.ReviewDecision == ReviewChangesRequested }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			w := newFastPollWorld(t)
			if _, err := w.s.FullPullRequest(ctx, "o/r", tc.number, false); err != nil {
				t.Fatal(err)
			}
			if err := tc.write(w.s); err != nil {
				t.Fatal(err)
			}
			id := map[int]string{1: "PR_a", 2: "PR_b"}[tc.number]
			w.g.edit(id, func(p *PullRequest) {
				tc.undo(p)
				p.UpdatedAt = time.Date(2027, 1, 1, 0, 0, 0, 0, time.UTC)
			})
			if d, err := w.s.FullPullRequest(ctx, "o/r", tc.number, true); err != nil || !tc.undone(d.PullRequest) {
				t.Errorf("Refresh shows %+v, %v; want what GitHub has", d.PullRequest, err)
			}
			pollOnce(t, w.s, w.f)
			d := w.s.Snapshot().Dashboard
			if i := slices.IndexFunc(slices.Concat(d.Authored, d.ReviewRequested), func(p PullRequest) bool { return p.ID == id && tc.undone(p) }); i < 0 {
				t.Errorf("the lists have %+v and %+v", d.Authored, d.ReviewRequested)
			}
		})
	}
}

// Whoever sees a push first, the cached detail stays of the commit whose changes and checks
// it has, and says so with its head: that is what somebody looks at who merges or reviews,
// so neither goes through for the commits they were not shown. It is read again meanwhile,
// and its diff is the one of its own two commits.
func TestADetailNamesTheHeadOfItsContents(t *testing.T) {
	ctx := context.Background()
	h1, b1, h2, b2 := strings.Repeat("a", 40), strings.Repeat("1", 40), strings.Repeat("b", 40), strings.Repeat("2", 40)
	for _, tc := range []struct {
		name string
		sees func(*testing.T, fastPollWorld)
	}{
		{"a fast poll", func(t *testing.T, w fastPollWorld) { onWorker(t, w.s, w.s.hotPoll) }},
		{"a poll", func(t *testing.T, w fastPollWorld) { pollOnce(t, w.s, w.f) }},
		{"a lookup", func(t *testing.T, w fastPollWorld) {
			if _, err := w.s.LookupPullRequest(ctx, "o/r", 1); err != nil {
				t.Fatal(err)
			}
		}},
	} {
		t.Run(tc.name+" sees the push", func(t *testing.T) {
			var raw *fakeRaw
			w := newFastPollWorld(t, func(o *Options) {
				raw = &fakeRaw{fakeRunner: o.Runner.(*fakeRunner), answer: func(path, _ string, _ int64) (RawResponse, error) {
					return RawResponse{Body: []byte(path + "\n")}, nil
				}}
				o.Runner = raw
			})
			w.g.edit("PR_a", func(p *PullRequest) { p.HeadSHA, p.BaseSHA, p.MergeStateStatus = h1, b1, "CLEAN" })
			if _, err := w.s.PullRequest(ctx, "o/r", 1); err != nil {
				t.Fatal(err)
			}
			if _, err := w.s.FullPullRequest(ctx, "o/r", 1, true); err != nil {
				t.Fatal(err)
			}
			if _, err := w.s.PullRequestDiff(ctx, "o/r", 1, false); err != nil {
				t.Fatal(err)
			}
			w.g.edit("PR_a", func(p *PullRequest) {
				p.HeadSHA, p.BaseSHA, p.UpdatedAt = h2, b2, p.UpdatedAt.Add(time.Minute)
			})
			tc.sees(t, w)
			if p, _ := w.s.CachedPullRequest("o/r", 1); p.HeadSHA != h2 {
				t.Fatalf("nothing saw the push: %s", p.HeadSHA)
			}

			w.g.failNext("PullRequestFull", errors.New("GitHub is away")) // so the old one stays for now
			d, err := w.s.FullPullRequest(ctx, "o/r", 1, false)
			if err != nil || !d.Refreshing {
				t.Errorf("the detail counts as current (%v)", err)
			}
			if shown := d.Commits[len(d.Commits)-1].SHA; d.PullRequest.HeadSHA != shown || d.PullRequest.BaseSHA != b1 {
				t.Errorf("the detail says %s on %s, and shows the commits up to %s", d.PullRequest.HeadSHA, d.PullRequest.BaseSHA, shown)
			}
			settleWorker(t, w.s)
			if diff, err := w.s.PullRequestDiff(ctx, "o/r", 1, false); err != nil || diff.HeadSHA != h1 || diff.BaseSHA != b1 || len(raw.calls()) != 1 {
				t.Errorf("the diff is of %s...%s (%v) after %d requests, want the one shown before", diff.BaseSHA, diff.HeadSHA, err, len(raw.calls()))
			}
			seen := d.PullRequest.HeadSHA
			if _, err := w.s.MergePullRequest(ctx, "o/r", 1, MergeRequest{Method: MergeSquash, ExpectedHeadSHA: seen}); !errors.Is(err, ErrFailedPrecondition) {
				t.Errorf("merged commits that were never shown: %v", err)
			}
			if _, err := w.s.SubmitPullRequestReview(ctx, "o/r", 1, ReviewSubmission{Event: ReviewEventComment, Body: "Fine.", ExpectedHeadSHA: seen}); !errors.Is(err, ErrFailedPrecondition) {
				t.Errorf("reviewed commits that were never shown: %v", err)
			}
			if n := len(w.g.merges()) + len(w.g.reviewCalls()); n != 0 {
				t.Errorf("GitHub was asked to %d times", n)
			}
			if d, err := w.s.FullPullRequest(ctx, "o/r", 1, false); err != nil || d.PullRequest.HeadSHA != h2 || d.PullRequest.BaseSHA != b2 || d.Commits[0].SHA != h2 {
				t.Errorf("after the read: %s on %s, %v", d.PullRequest.HeadSHA, d.PullRequest.BaseSHA, err)
			}
		})
	}
}
