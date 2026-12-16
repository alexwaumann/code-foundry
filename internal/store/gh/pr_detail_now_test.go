package gh

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// A detail has the pull request twice: as everybody else shows it at that moment, and with what
// was read of one commit. The first always is what PullRequestSummary gives, whatever happened
// and whoever saw it, also while the detail cannot be read. The second keeps the commit whose
// checks and commits are shown until the next one's are there. Then the two are the same.
func TestADetailHasThePullRequestAsItIsNow(t *testing.T) {
	ctx := context.Background()
	h1, h2 := strings.Repeat("a", 40), strings.Repeat("b", 40)
	green := CheckRollup{State: RollupSuccess, Total: 3, Passed: 3}
	running := CheckRollup{State: RollupPending, Total: 3, Pending: 3}
	for _, tc := range []struct {
		name  string
		do    func(*testing.T, *writeWorld) error // what happens after the push
		shows func(PullRequest) bool
	}{
		{"nothing more", func(*testing.T, *writeWorld) error { return nil }, func(p PullRequest) bool { return p.State == PullRequestOpen }},
		// One that is made here reads the detail first, so this one is somebody else's.
		{"a merge", func(t *testing.T, w *writeWorld) error {
			w.g.edit("PR_4", func(p *PullRequest) {
				p.State, p.UpdatedAt = PullRequestMerged, p.UpdatedAt.Add(time.Minute)
				p.MergedAt = p.UpdatedAt
			})
			w.poll(t)
			return nil
		}, func(p PullRequest) bool { return p.State == PullRequestMerged }},
		{"a close", func(_ *testing.T, w *writeWorld) error {
			_, err := w.s.SetPullRequestClosed(ctx, "o/r", 4, true)
			return err
		},
			func(p PullRequest) bool { return p.State == PullRequestClosed }},
		{"a comment", func(_ *testing.T, w *writeWorld) error {
			_, err := w.s.AddPullRequestComment(ctx, "o/r", 4, "looked")
			return err
		},
			func(p PullRequest) bool { return p.Comments == 4 }},
		{"a review", func(_ *testing.T, w *writeWorld) error {
			_, err := w.s.SubmitPullRequestReview(ctx, "o/r", 4, ReviewSubmission{Event: ReviewEventApprove, ExpectedHeadSHA: h2})
			return err
		}, func(p PullRequest) bool { return p.Reviews == 2 }},
	} {
		for _, pushed := range []bool{true, false} {
			t.Run(tc.name+map[bool]string{true: " after a push", false: " without a push"}[pushed], func(t *testing.T) {
				w := newWriteWorld(t)
				var away atomic.Bool // GitHub does not tell of one pull request, only of lists
				w.w.mu.Lock()
				github := w.w.graphql
				w.w.mu.Unlock()
				w.w.setDoc(func(op, doc string, vars map[string]any) (json.RawMessage, error) {
					if away.Load() && op == "PullRequestFull" {
						return nil, errors.New("GitHub is away")
					}
					return github(op, doc, vars)
				})
				first := h1
				if !pushed {
					first = h2
				}
				w.g.edit("PR_4", func(p *PullRequest) {
					p.HeadSHA, p.BaseSHA, p.Checks, p.Additions = first, h1, green, 10
				})
				look := func(when string) FullPullRequest {
					t.Helper()
					d, err := w.s.FullPullRequest(ctx, "o/r", 4, false)
					if err != nil {
						t.Fatalf("%s: %v", when, err)
					}
					p, err := w.s.PullRequestSummary(ctx, "o/r", 4)
					if err != nil || !samePullRequestValue(d.Now, p) || d.Now.Revision == 0 {
						t.Errorf("%s the detail has the pull request as\n%+v, and it is\n%+v (%v)", when, d.Now, p, err)
					}
					if d.PullRequest.HeadSHA == d.Now.HeadSHA && !samePullRequestValue(d.PullRequest, d.Now) {
						t.Errorf("%s what was read of the head differs:\n%+v\n%+v", when, d.PullRequest, d.Now)
					}
					return d
				}
				if _, err := w.s.FullPullRequest(ctx, "o/r", 4, true); err != nil {
					t.Fatal(err)
				}
				look("at first")

				// what was read is of h1, or of the only commit that there is.
				of := func(when string, d FullPullRequest) {
					t.Helper()
					p := d.PullRequest
					if p.HeadSHA != first || d.Commits[len(d.Commits)-1].SHA != first || p.Checks != green || p.Additions != 10 {
						t.Errorf("%s the detail is of %s with the checks %+v and %d additions", when, p.HeadSHA, p.Checks, p.Additions)
					}
				}
				away.Store(true)
				if pushed {
					w.g.edit("PR_4", func(p *PullRequest) {
						p.HeadSHA, p.BaseSHA, p.Checks, p.Additions, p.UpdatedAt = h2, h2, running, 20, p.UpdatedAt.Add(time.Minute)
					})
					w.poll(t)
					d := look("after the push")
					of("after the push", d)
					if d.Now.HeadSHA != h2 || d.Now.BaseSHA != h2 || d.Now.Checks != running || d.Now.Additions != 20 {
						t.Errorf("the push is not in the pull request: %+v", d.Now)
					}
				}
				if err := tc.do(t, w); err != nil {
					t.Fatal(err)
				}
				d := look("with the reply")
				of("with the reply", d)
				if !tc.shows(d.Now) {
					t.Errorf("the reply is there and the pull request is %+v", d.Now)
				}

				settleWorker(t, w.s) // what is asked for now is not the read that fails
				away.Store(false)
				if _, err := w.s.FullPullRequest(ctx, "o/r", 4, true); err != nil {
					t.Fatal(err)
				}
				if d := look("read again"); d.PullRequest.HeadSHA != h2 || d.Now.HeadSHA != h2 || !tc.shows(d.Now) {
					t.Errorf("read again it is of %s, and the pull request is %+v", d.PullRequest.HeadSHA, d.Now)
				}
			})
		}
	}
}
