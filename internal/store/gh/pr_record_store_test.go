package gh

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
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
			if p, _ := w.s.CachedPullRequest("o/r", 1); d.PullRequest.Revision != 0 || p.Revision == 0 {
				t.Errorf("the detail has revision %d and the lists %d, want the detail to be the older", d.PullRequest.Revision, p.Revision)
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

// GitHub computes the mergeability after a push, which moves no updatedAt. The polls ask
// again for it, whoever was told first that it is not known yet.
func TestMergeabilityThatAReadFoundUnknown(t *testing.T) {
	ctx := context.Background()
	for _, tc := range []struct {
		name string
		read func(*Store) error
	}{
		{"a detail", func(s *Store) error { _, err := s.FullPullRequest(ctx, "o/r", 1, true); return err }},
		{"a lookup", func(s *Store) error { _, err := s.LookupPullRequest(ctx, "o/r", 1); return err }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			w := newFastPollWorld(t)
			w.g.edit("PR_a", func(p *PullRequest) {
				p.HeadSHA, p.UpdatedAt = strings.Repeat("e", 40), p.UpdatedAt.Add(time.Minute)
				p.Mergeable, p.MergeStateStatus = MergeableUnknown, "UNKNOWN"
			})
			if err := tc.read(w.s); err != nil {
				t.Fatal(err)
			}
			pollOnce(t, w.s, w.f)
			w.g.edit("PR_a", func(p *PullRequest) { p.Mergeable, p.MergeStateStatus = MergeableConflicting, "DIRTY" })
			pollOnce(t, w.s, w.f)
			if p := w.s.Snapshot().Dashboard.Authored[0]; p.Mergeable != MergeableConflicting {
				t.Errorf("the list says %s, GitHub CONFLICTING", p.Mergeable)
			}
			from := w.f.ncalls()
			pollOnce(t, w.s, w.f)
			if ops := w.f.opsSince(from); slices.Contains(ops, "PullRequestDetails") {
				t.Errorf("still asks: %v", ops)
			}
		})
	}
}

// Somebody opens a thread on a branch while a poll is under way that did not ask for this
// branch. The poll finds a change of its pull request, and the next one finds nothing new:
// the first one tells.
func TestABranchOpenedDuringAPoll(t *testing.T) {
	ctx := context.Background()
	const title = "Another title"
	check := func(t *testing.T, s *Store, polled *bus.Subscription[Polled], events *bus.Subscription[BranchPullRequestsUpdated], head string, finish func()) {
		t.Helper()
		got, err := s.BranchPullRequests(ctx, "o/r", head)
		if err != nil || len(got.PullRequests) != 1 || got.PullRequests[0].Title == title {
			t.Fatalf("during the poll: %+v, %v", got, err)
		}
		drain(events)
		finish()
		awaitPoll(t, polled)
		if got, _ := s.BranchPullRequests(ctx, "o/r", head); got.PullRequests[0].Title != title {
			t.Fatalf("after the poll: %+v", got)
		}
		if drain(events) == 0 {
			t.Error("the list changed, and no event says so")
		}
	}
	rename := func(g *fakeGitHub) {
		g.edit("PR_a", func(p *PullRequest) { p.Title, p.UpdatedAt = title, p.UpdatedAt.Add(time.Minute) })
	}
	details := gateKey{"PullRequestDetails", false, 1}

	t.Run("a list that was not watched any more", func(t *testing.T) {
		var b *bus.Bus
		g, r, s, polled := newReadLaneStore(t, func(o *Options) { b, o.BranchWatch = o.Bus, time.Hour })
		events := bus.Subscribe[BranchPullRequestsUpdated](b, 64)
		head := onGitHub(g).HeadRef
		g.setBranch("o/r", head, "PR_a")
		if _, err := s.BranchPullRequests(ctx, "o/r", head); err != nil {
			t.Fatal(err)
		}
		waitFor(t, "the branch's poll", func() bool {
			s.mu.Lock()
			defer s.mu.Unlock()
			return !s.pollAgain && s.pollNext.After(s.opts.Now())
		})
		settleWorker(t, s)
		drain(polled)
		s.mu.Lock()
		clear(s.watches)
		s.mu.Unlock()
		rename(g)
		q := gateRequests(t, r, details)
		if err := s.Refresh(ctx, ""); err != nil {
			t.Fatal(err)
		}
		q.wait(details)
		check(t, s, polled, events, head, func() { q.open(details) })
	})
	t.Run("the first poll after a restart", func(t *testing.T) {
		db := openTestDB(t)
		w := newFastPollWorld(t, func(o *Options) { o.DB = db })
		rename(w.g)
		r, b := &readLaneRunner{g: w.g}, bus.New()
		q := gateRequests(t, r, gateKey{"Poll", false, 1})
		polled, events := bus.Subscribe[Polled](b, 64), bus.Subscribe[BranchPullRequestsUpdated](b, 64)
		s := startStore(t, testOptions(db, r, b))
		if err := s.Track("o/r"); err != nil {
			t.Fatal(err)
		}
		if err := s.Refresh(ctx, ""); err != nil {
			t.Fatal(err)
		}
		q.wait(gateKey{"Poll", false, 1})
		check(t, s, polled, events, w.head, func() { q.open(gateKey{"Poll", false, 1}) })
	})
}

// One of GitHub's servers answers a poll with what was before the last one. Nothing is
// announced for it, nor for the next poll that has the new state again, unless GitHub stays
// with it.
func TestAnOldPollAnswerIsNotAnnounced(t *testing.T) {
	w := newFastPollWorld(t)
	changes := bus.Subscribe[PullRequestChanged](w.b, 64)
	was := onGitHub(w.g)
	failed := was
	failed.UpdatedAt = was.UpdatedAt.Add(time.Minute)
	failed.Checks = CheckRollup{State: RollupFailure, Total: 12, Passed: 11, Failed: 1}
	for i, st := range []struct {
		has       PullRequest
		announced int
	}{{failed, 1}, {was, 0}, {failed, 0}, {failed, 0}, {was, 0}, {was, 1}, {was, 0}} {
		w.g.edit("PR_a", func(p *PullRequest) { p.UpdatedAt, p.Checks = st.has.UpdatedAt, st.has.Checks })
		pollOnce(t, w.s, w.f)
		if evs := changedEvents(changes); len(evs) != st.announced {
			t.Errorf("poll %d announced %s, want %d events", i+1, kinds(evs), st.announced)
		}
	}
}
