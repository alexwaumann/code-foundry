package gh

import (
	"context"
	"slices"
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
