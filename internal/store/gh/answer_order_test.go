package gh

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
)

// requestGates stops requests of a readLaneRunner where a test wants them: before GitHub
// looks at its state (sent), or with the answer on its way (answered).
type requestGates struct {
	t *testing.T
	m map[gateKey]*gate
}

type gateKey struct {
	op       string
	answered bool
	n        int // the nth request of op to come here, from 1
}

type gate struct {
	reached chan struct{}
	open    context.Context
	let     context.CancelFunc
}

// gateRequests begins to count r's requests and lets through all that no gate stops.
func gateRequests(t *testing.T, r *readLaneRunner, gates ...gateKey) *requestGates {
	q := &requestGates{t: t, m: map[gateKey]*gate{}}
	for _, k := range gates {
		open, let := context.WithCancel(context.Background())
		q.m[k] = &gate{make(chan struct{}), open, let}
		t.Cleanup(let) // a store ends only when its requests do
	}
	seen := map[gateKey]int{} // under r.mu
	pass := func(op string, answered bool) {
		r.mu.Lock()
		at := gateKey{op: op, answered: answered}
		seen[at]++
		at.n = seen[at]
		r.mu.Unlock()
		if g := q.m[at]; g != nil {
			close(g.reached)
			<-g.open.Done()
		}
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	r.ops = nil
	r.onOp = func(_ context.Context, op string, _ bool) { pass(op, false) }
	r.afterOp = func(_ context.Context, op string, data json.RawMessage, err error) (json.RawMessage, error) {
		pass(op, true)
		return data, err
	}
	return q
}

func (q *requestGates) wait(k gateKey) {
	q.t.Helper()
	await(q.t, fmt.Sprintf("%+v", k), q.m[k].reached)
}

func (q *requestGates) open(k gateKey) { q.m[k].let() }

// heldRead sends a poll and then a read, lets GitHub answer the read, makes edit on GitHub
// and answers the poll after it. It returns once the poll is applied, with the read's old
// answer still on its way: release lets it land and done is closed when read has returned.
func heldRead(t *testing.T, r *readLaneRunner, s *Store, polled *bus.Subscription[Polled], readOp string, read, edit func()) (release func(), done <-chan struct{}) {
	t.Helper()
	poll, answer := gateKey{"Poll", false, 1}, gateKey{readOp, true, 1}
	q := gateRequests(t, r, poll, answer)
	if err := s.Refresh(context.Background(), ""); err != nil {
		t.Fatal(err)
	}
	q.wait(poll)
	returned := make(chan struct{})
	go func() {
		defer close(returned)
		read()
	}()
	q.wait(answer)
	edit()
	q.open(poll)
	awaitPoll(t, polled)
	return func() { q.open(answer) }, returned
}

func awaitPoll(t *testing.T, polled *bus.Subscription[Polled]) {
	t.Helper()
	select {
	case <-polled.C():
	case <-time.After(5 * time.Second):
		t.Fatal("the poll did not end")
	}
}

func onGitHub(g *fakeGitHub) PullRequest {
	g.mu.Lock()
	defer g.mu.Unlock()
	return *g.prs["PR_a"]
}

func await(t *testing.T, what string, ch <-chan struct{}) {
	t.Helper()
	select {
	case <-ch:
	case <-time.After(5 * time.Second):
		t.Fatalf("timed out waiting for %s", what)
	}
}

// countOps is how many requests of ops r has had since the test began to count.
func countOps(r *readLaneRunner, ops ...string) int {
	_, _, _, had := r.stats()
	n := 0
	for _, op := range had {
		if slices.Contains(ops, op) {
			n++
		}
	}
	return n
}

// A read that GitHub answered before an edit lands after a poll that was answered after it.
// Although the read was sent last, its copy is the older one: it says that a newer one is
// coming, and one more request brings that.
func TestReadAnsweredBeforeAnEditThePollSaw(t *testing.T) {
	ctx := context.Background()
	for _, tc := range []struct {
		name string
		edit func(*PullRequest)
	}{
		{"an edit", func(p *PullRequest) { p.UpdatedAt = p.UpdatedAt.Add(time.Second) }},
		{"a merge within the same second", func(p *PullRequest) {
			p.State, p.MergedAt, p.Mergeable, p.MergeStateStatus = PullRequestMerged, p.UpdatedAt, "", ""
		}},
		{"a push within the same second", func(p *PullRequest) { p.HeadSHA = "00000000000000000000000000000000000000ff" }},
		{"a check failed, which does not move updatedAt", func(p *PullRequest) {
			p.Checks = CheckRollup{State: RollupFailure, Total: 3, Passed: 2, Failed: 1}
		}},
		{"a check passed while others run", func(p *PullRequest) { p.Checks.Passed, p.Checks.Pending = 2, 1 }},
	} {
		for _, cached := range []bool{false, true} {
			name := tc.name + ", first look"
			if cached {
				name = tc.name + ", shown before"
			}
			t.Run(name, func(t *testing.T) {
				g, r, s, polled := newReadLaneStore(t, nil)
				if tc.name == "a check passed while others run" {
					g.edit("PR_a", func(p *PullRequest) { p.Checks = CheckRollup{State: RollupPending, Total: 3, Passed: 1, Pending: 2} })
					if err := s.Refresh(ctx, ""); err != nil {
						t.Fatal(err)
					}
					awaitPoll(t, polled)
				}
				if cached {
					if _, err := s.FullPullRequest(ctx, "o/r", 1, true); err != nil {
						t.Fatal(err)
					}
				}
				var got FullPullRequest
				var readErr error
				release, done := heldRead(t, r, s, polled, "PullRequestFull",
					func() { got, readErr = s.FullPullRequest(ctx, "o/r", 1, true) },
					func() { g.setBody("PR_a", "new body"); g.edit("PR_a", tc.edit) })
				release()
				await(t, "the read", done)
				if readErr != nil {
					t.Fatal(readErr)
				}
				if got.Body != "new body" && !got.Refreshing {
					t.Errorf("the old copy was given as current")
				}
				settleWorker(t, s)
				now, err := s.FullPullRequest(ctx, "o/r", 1, false)
				if err != nil {
					t.Fatal(err)
				}
				want := onGitHub(g)
				if now.Refreshing || !now.PullRequest.UpdatedAt.Equal(want.UpdatedAt) || now.PullRequest.State != want.State ||
					now.PullRequest.HeadSHA != want.HeadSHA || now.PullRequest.Checks != want.Checks {
					t.Errorf("afterwards it shows %+v (refreshing %v), GitHub has %+v", now.PullRequest, now.Refreshing, want)
				}
				// A refresh of the checks finds that they settled and then reads the rest.
				if full, checks := countOps(r, "PullRequestFull"), countOps(r, "Checks"); full > 2 || checks > 1 {
					t.Errorf("%d full reads and %d of checks, want the held one and one more", full, checks)
				}
			})
		}
	}
}

// PullRequest has no event that would tell its caller of a newer copy, so it asks again
// itself. What it found old is not kept in SQLite, where nothing would say so.
func TestPullRequestAnsweredBeforeAnEditThePollSaw(t *testing.T) {
	ctx := context.Background()
	for _, tc := range []struct {
		name string
		edit func(*PullRequest)
	}{
		{"an edit", func(p *PullRequest) { p.UpdatedAt = p.UpdatedAt.Add(time.Second) }},
		{"a check failed", func(p *PullRequest) { p.Checks = CheckRollup{State: RollupFailure, Total: 3, Passed: 2, Failed: 1} }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			g, r, s, polled := newReadLaneStore(t, func(o *Options) { o.DetailTTL = time.Hour })
			var got PullRequestDetail
			var readErr error
			release, done := heldRead(t, r, s, polled, "PullRequest",
				func() { got, readErr = s.PullRequest(ctx, "o/r", 1) },
				func() { g.edit("PR_a", tc.edit) })
			release()
			await(t, "the read", done)
			want := onGitHub(g)
			if readErr != nil || !got.PullRequest.UpdatedAt.Equal(want.UpdatedAt) || got.PullRequest.Checks != want.Checks {
				t.Errorf("got %+v, %v; GitHub has %+v", got.PullRequest, readErr, want)
			}
			if _, err := s.PullRequest(ctx, "o/r", 1); err != nil {
				t.Fatal(err)
			}
			if n := countOps(r, "PullRequest"); n != 2 {
				t.Errorf("%d requests, want the held one and one more", n)
			}
		})
	}

	t.Run("the second request fails", func(t *testing.T) {
		g, r, s, polled := newReadLaneStore(t, func(o *Options) { o.DetailTTL = time.Hour })
		release, done := heldRead(t, r, s, polled, "PullRequest",
			func() { _, _ = s.PullRequest(ctx, "o/r", 1) },
			func() { g.edit("PR_a", func(p *PullRequest) { p.UpdatedAt = p.UpdatedAt.Add(time.Second) }) })
		r.mu.Lock()
		answer := r.customGraphQL
		r.customGraphQL = func(op, doc string, vars map[string]any) (json.RawMessage, error, bool) {
			if op == "PullRequest" {
				return nil, ErrNotFound, true
			}
			return answer(op, doc, vars)
		}
		r.mu.Unlock()
		release()
		await(t, "the read", done)
		r.mu.Lock()
		r.customGraphQL = answer
		r.mu.Unlock()
		s.prDetails.mu.Lock()
		clear(s.prDetails.m) // as if evicted
		s.prDetails.mu.Unlock()
		got, err := s.PullRequest(ctx, "o/r", 1)
		if err != nil || !got.PullRequest.UpdatedAt.Equal(onGitHub(g).UpdatedAt) {
			t.Errorf("SQLite gave the old copy as current: %v, %v", got.PullRequest.UpdatedAt, err)
		}
	})
}

// The reviewer cache drops what was asked before a poll saw the pull request move.
func TestReviewersAnsweredBeforeAnEditThePollSaw(t *testing.T) {
	ctx := context.Background()
	g, r, s, polled := newReadLaneStore(t, nil)
	if _, err := s.FullPullRequest(ctx, "o/r", 1, true); err != nil {
		t.Fatal(err)
	}
	release, done := heldRead(t, r, s, polled, "ReviewerCandidates",
		func() { _, _ = s.ReviewerCandidates(ctx, "o/r", 1, "") },
		func() { g.edit("PR_a", func(p *PullRequest) { p.UpdatedAt = p.UpdatedAt.Add(time.Second) }) })
	release()
	await(t, "the read", done)
	if _, err := s.ReviewerCandidates(ctx, "o/r", 1, "ali"); err != nil {
		t.Fatal(err)
	}
	if n := countOps(r, "ReviewerCandidates"); n != 2 {
		t.Errorf("%d requests, want 2: the first answer was kept", n)
	}
}

// Reads that never reach the updatedAt that the poll saw end in no loop: one more request,
// and then what GitHub gives counts until the next poll.
func TestReadThatNeverCatchesUp(t *testing.T) {
	ctx := context.Background()
	g, r, s, polled := newReadLaneStore(t, nil)
	var before, after []byte
	release, done := heldRead(t, r, s, polled, "PullRequestFull",
		func() { _, _ = s.FullPullRequest(ctx, "o/r", 1, true) },
		func() {
			g.edit("PR_a", func(p *PullRequest) {
				before = []byte(p.UpdatedAt.Format(time.RFC3339))
				p.UpdatedAt = p.UpdatedAt.Add(time.Second)
				after = []byte(p.UpdatedAt.Format(time.RFC3339))
			})
		})
	r.mu.Lock()
	r.afterOp = func(_ context.Context, op string, data json.RawMessage, err error) (json.RawMessage, error) {
		if op == "PullRequestFull" {
			data = bytes.ReplaceAll(data, after, before)
		}
		return data, err
	}
	r.mu.Unlock()
	release()
	await(t, "the read", done)
	look := func(want int, when string) {
		t.Helper()
		for range 5 {
			if _, err := s.FullPullRequest(ctx, "o/r", 1, false); err != nil {
				t.Fatal(err)
			}
			settleWorker(t, s)
		}
		if n := countOps(r, "PullRequestFull"); n != want {
			t.Errorf("%s: %d full reads, want %d", when, n, want)
		}
	}
	look(2, "after the poll")
	for i := range 2 { // as before: each poll finds the copy old and has it read once
		if err := s.Refresh(ctx, ""); err != nil {
			t.Fatal(err)
		}
		awaitPoll(t, polled)
		look(3+i, "after the next poll")
	}
}

// Without an overlap nothing is asked twice: one read for each move that a poll saw.
func TestRequestsWithoutAnOverlap(t *testing.T) {
	ctx := context.Background()
	g, r, s, polled := newReadLaneStore(t, func(o *Options) { o.DetailTTL = time.Hour })
	g.addPR(fakePR("PR_d", "o/r", 7, time.Date(2026, 10, 8, 12, 0, 0, 0, time.UTC)), sectionAuthored)
	if err := s.Refresh(ctx, ""); err != nil {
		t.Fatal(err)
	}
	awaitPoll(t, polled)
	r.mu.Lock()
	r.ops = nil
	r.mu.Unlock()
	look := func() {
		t.Helper()
		for range 3 {
			if _, err := s.FullPullRequest(ctx, "o/r", 1, false); err != nil {
				t.Fatal(err)
			}
			settleWorker(t, s)
			if _, err := s.PullRequest(ctx, "o/r", 7); err != nil {
				t.Fatal(err)
			}
		}
	}
	look()
	for i, edit := range []func(*PullRequest){
		func(p *PullRequest) { p.UpdatedAt = p.UpdatedAt.Add(time.Second) },
		func(p *PullRequest) { p.Checks = CheckRollup{State: RollupPending, Total: 4, Passed: 1, Pending: 3} },
		func(p *PullRequest) { p.Checks.Passed, p.Checks.Pending = 3, 1 },
		func(p *PullRequest) { p.Checks = CheckRollup{State: RollupSuccess, Total: 3, Passed: 3} },
		func(p *PullRequest) {
			p.HeadSHA, p.UpdatedAt = "00000000000000000000000000000000000000ff", p.UpdatedAt.Add(time.Second)
		},
		func(*PullRequest) {},
	} {
		g.edit("PR_a", edit)
		g.edit("PR_d", edit)
		if err := s.Refresh(ctx, ""); err != nil {
			t.Fatal(err)
		}
		awaitPoll(t, polled)
		// The checks go on between the poll and the read.
		if i == 1 {
			g.edit("PR_a", func(p *PullRequest) { p.Checks.Passed, p.Checks.Pending = 2, 2 })
		}
		look()
	}
	for op, want := range map[string]int{"PullRequestFull": 5, "Checks": 1, "PullRequest": 6} {
		if n := countOps(r, op); n != want {
			t.Errorf("%s: %d requests, want %d", op, n, want)
		}
	}
}

// A refresh in the background runs beside a read that someone waits for. Whichever GitHub
// answered last counts, also when the other one lands after it.
func TestBackgroundRefreshBesideARead(t *testing.T) {
	ctx := context.Background()
	ticks := func(passed int) func(*PullRequest) {
		return func(p *PullRequest) {
			p.Checks = CheckRollup{State: RollupPending, Total: 5, Passed: passed, Pending: 5 - passed}
		}
	}
	later := func(p *PullRequest) { p.UpdatedAt = p.UpdatedAt.Add(time.Second) }
	for _, tc := range []struct {
		name          string
		first, second func(*PullRequest) // what the poll sees, and what comes after
		op            string             // of the background refresh
		readIsOlder   bool
		more          int // requests after the two
	}{
		{"the read lands last with older checks", ticks(2), ticks(3), "Checks", true, 1},
		{"the checks land last and are older", ticks(2), ticks(3), "Checks", false, 1},
		{"the whole refresh lands last and is older", later, later, "PullRequestFull", false, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			g, r, s, polled := newReadLaneStore(t, nil)
			g.edit("PR_a", ticks(1))
			if err := s.Refresh(ctx, ""); err != nil {
				t.Fatal(err)
			}
			awaitPoll(t, polled)
			if _, err := s.FullPullRequest(ctx, "o/r", 1, true); err != nil {
				t.Fatal(err)
			}

			// The poll lets the read onto the read lane, and has the background refresh follow.
			poll := gateKey{"Poll", false, 1}
			read := gateKey{"PullRequestFull", tc.readIsOlder, 1}
			refresh := gateKey{tc.op, !tc.readIsOlder, 1}
			q := gateRequests(t, r, poll, read, refresh)
			if err := s.Refresh(ctx, ""); err != nil {
				t.Fatal(err)
			}
			q.wait(poll)
			g.edit("PR_a", tc.first)
			returned := make(chan struct{})
			go func() {
				defer close(returned)
				_, _ = s.FullPullRequest(ctx, "o/r", 1, true)
			}()
			q.wait(read)
			q.open(poll)
			awaitPoll(t, polled)
			if d, err := s.FullPullRequest(ctx, "o/r", 1, false); err != nil || !d.Refreshing {
				t.Fatalf("the poll asked for no refresh: %v", err)
			}
			q.wait(refresh)
			g.edit("PR_a", tc.second)
			if tc.readIsOlder {
				q.open(refresh)
				waitFor(t, "the refresh to land", func() bool {
					e, _ := s.full.entry(fullKey{"o/r", 1})
					return e.d.PullRequest.Checks == onGitHub(g).Checks
				})
				q.open(read)
				await(t, "the read", returned)
			} else {
				q.open(read)
				await(t, "the read", returned)
				q.open(refresh)
			}
			settleWorker(t, s)
			settleWorker(t, s) // what the refresh or the read asked for in turn
			if _, err := s.FullPullRequest(ctx, "o/r", 1, false); err != nil {
				t.Fatal(err)
			}
			settleWorker(t, s)
			now, err := s.FullPullRequest(ctx, "o/r", 1, false)
			if want := onGitHub(g); err != nil || now.Refreshing || now.PullRequest.Checks != want.Checks || !now.PullRequest.UpdatedAt.Equal(want.UpdatedAt) {
				t.Errorf("it shows %+v at %v (refreshing %v, %v), GitHub has %+v at %v", now.PullRequest.Checks, now.PullRequest.UpdatedAt, now.Refreshing, err, want.Checks, want.UpdatedAt)
			}
			if n := countOps(r, "PullRequestFull", "Checks"); n != 2+tc.more {
				t.Errorf("%d requests, want %d", n, 2+tc.more)
			}
		})
	}
}
