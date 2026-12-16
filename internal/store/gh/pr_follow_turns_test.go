package gh

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"testing"
	"time"
)

// turnsWorld is a store that is not running: the test makes each poll itself, a minute or a
// quarter of one after the last. Nothing is in a list but PR #1 to #3.
type turnsWorld struct {
	g   *fakeGitHub
	f   *fakeRunner
	s   *Store
	clk *testClock
	t0  time.Time
}

func newTurnsWorld(t *testing.T) turnsWorld {
	t.Helper()
	g, t0 := changeDrivenWorld()
	w := turnsWorld{g: g, f: (&fakeRunner{}).serve(g), clk: &testClock{}, t0: t0}
	opts := hotTestOptions(t, w.f, nil, func(o *Options) {
		o.Now = w.clk.now
		o.MinGap, o.UserGap = time.Microsecond, time.Microsecond
		o.PollInterval, o.HotPollInterval = time.Minute, DefaultHotPollInterval
	})
	var err error
	if w.s, err = New(context.Background(), opts); err != nil {
		t.Fatal(err)
	}
	if err := w.s.poll(context.Background()); err != nil { // the lists
		t.Fatal(err)
	}
	return w
}

func turnsID(n int) string { return fmt.Sprintf("PR_%d", n) }

// know puts the pull request n into the store and, unless it is gone, on GitHub.
func (w turnsWorld) know(n int, gone bool, edit func(*PullRequest)) PullRequest {
	p := fakePR(turnsID(n), "o/r", n, w.t0)
	if edit != nil {
		edit(&p)
	}
	if !gone {
		w.g.addPR(p)
	}
	w.s.records.observe(fullKey{}, readAnswer(p, w.s.reqSeq.Add(1), w.clk.now()))
	return p
}

func (w turnsWorld) read(t *testing.T, n int) {
	t.Helper()
	if _, err := w.s.PullRequestSummary(context.Background(), "o/r", n); err != nil {
		t.Fatal(err)
	}
}

// poll makes one poll and returns the pull requests that it asked for by themselves.
func (w turnsWorld) poll(t *testing.T, wantErr bool) []string {
	t.Helper()
	w.clk.advance(time.Minute)
	from := w.f.ncalls()
	if err := w.s.poll(context.Background()); (err != nil) != wantErr {
		t.Fatalf("poll: %v", err)
	}
	// The budget: one request, with no more ids than GitHub takes.
	wantOps(t, "a poll", w.f.opsSince(from), "Poll")
	ids := w.lastIDs(followedAlias)
	if len(ids) > followMax {
		t.Fatalf("a poll asks for %d", len(ids))
	}
	return ids
}

func (w turnsWorld) lastIDs(name string) []string {
	calls, _ := w.f.snapshot()
	return anyStrings(calls[len(calls)-1].vars[name])
}

// waits counts for how many polls in a row each pull request was not asked for.
type waits map[string]int

// polled counts one poll that asked for asked, and fails for who waited for bound polls.
func (w waits) polled(t *testing.T, i int, asked []string, bound int) {
	t.Helper()
	for id := range w {
		if w[id]++; slices.Contains(asked, id) {
			w[id] = 0
		}
		if w[id] >= bound {
			t.Fatalf("poll %d: %s was not asked for in %d polls", i, id, w[id])
		}
	}
}

// However many are followed, each is asked for once in as many polls as all of them fill, with
// the leases renewed in the same order each time, with others coming and going, and with some
// that GitHub does not have any more.
func TestFollowedTakeTurns(t *testing.T) {
	for _, tt := range []struct{ followed, gone, churn, bound int }{
		{followed: 60, gone: 10, churn: 2, bound: 1},
		{followed: 105, gone: 5, churn: 3, bound: 2},
		{followed: 200, bound: 2},
		{followed: 250, gone: 120, churn: 5, bound: 3},
	} {
		t.Run(fmt.Sprintf("%d, %d gone", tt.followed, tt.gone), func(t *testing.T) {
			w, waits := newTurnsWorld(t), waits{}
			next := 100
			var reading []int
			add := func(gone bool) {
				w.know(next, gone, nil)
				reading, waits[turnsID(next)] = append(reading, next), 0
				next++
			}
			for i := range tt.followed {
				add(i < tt.gone)
			}
			for i := range 12 {
				for _, n := range reading {
					w.read(t, n)
				}
				asked := w.poll(t, false)
				// Those that nobody reads any more stay until their lease ends.
				followed := map[string]bool{}
				for k := range w.s.followed {
					followed[turnsID(k.number)] = true
				}
				if len(asked) != min(len(followed), followMax) {
					t.Fatalf("poll %d asks for %d of %d", i, len(asked), len(followed))
				}
				for id := range waits {
					if !followed[id] {
						delete(waits, id)
					}
				}
				waits.polled(t, i, asked, tt.bound)
				// As many come as go. A new one is asked for before those that had a turn.
				for range tt.churn {
					reading = slices.Delete(reading, len(reading)/2, len(reading)/2+1)
					add(false)
				}
			}
		})
	}
}

// A poll that GitHub did not answer was nobody's turn, also if it answered all but this part.
func TestFailedPollIsNobodysTurn(t *testing.T) {
	for name, fail := range map[string]func(turnsWorld) bool{
		"the request": func(w turnsWorld) bool {
			w.g.failNext("Poll", errors.New("boom"))
			return true
		},
		"this part of it": func(w turnsWorld) bool {
			w.f.setDoc(func(op, doc string, vars map[string]any) (json.RawMessage, error) {
				w.f.setDoc(w.g.respond) // the next one is answered
				return without(w.g.respond, followedAlias)(op, doc, vars)
			})
			return false
		},
	} {
		t.Run(name, func(t *testing.T) {
			w := newTurnsWorld(t)
			for n := 100; n < 250; n++ {
				w.know(n, false, nil)
				w.read(t, n)
			}
			first := w.poll(t, false)
			failed := w.poll(t, fail(w))
			again := w.poll(t, false)
			if !slices.Equal(failed, again) {
				t.Errorf("after the failure other ones are asked for: %v, then %v", failed, again)
			}
			if slices.Equal(first, failed) {
				t.Errorf("twice the same: %v", first)
			}
		})
	}
}

// without answers as respond does but for the field, which GitHub failed to find.
func without(respond func(op, doc string, vars map[string]any) (json.RawMessage, error), field string) func(op, doc string, vars map[string]any) (json.RawMessage, error) {
	return func(op, doc string, vars map[string]any) (json.RawMessage, error) {
		data, err := respond(op, doc, vars)
		if err != nil {
			return data, err
		}
		var top map[string]json.RawMessage
		if err := json.Unmarshal(data, &top); err != nil {
			return nil, err
		}
		top[field] = json.RawMessage("null")
		data, err = json.Marshal(top)
		if err != nil {
			return nil, err
		}
		return data, &PartialError{Errors: toGraphQLErrors([]map[string]any{{"message": "Something went wrong", "path": []any{field}}})}
	}
}

// A list that failed says nothing of its pull requests, so those followed are asked for by
// themselves until it is back.
func TestFollowedOfAFailedList(t *testing.T) {
	w := newTurnsWorld(t)
	w.read(t, 1) // of the authored
	w.read(t, 2) // of those to review
	if ids := w.poll(t, false); ids != nil {
		t.Errorf("the lists have them, and the poll asks for %v", ids)
	}
	w.f.setDoc(without(w.g.respond, sectionAlias(sectionAuthored)))
	w.poll(t, false)
	if ids := w.poll(t, false); !slices.Equal(ids, []string{"PR_a"}) {
		t.Errorf("while the list fails the poll asks for %v", ids)
	}
	w.f.setDoc(w.g.respond)
	w.poll(t, false)
	if ids := w.poll(t, false); ids != nil {
		t.Errorf("the list is back, and the poll asks for %v", ids)
	}
}

// The fast poll's few places go round too: among the open details, and among those that are
// only followed, which keep some places however many details there are.
func TestFastPollTakesTurns(t *testing.T) {
	for _, tt := range []struct{ details, followed, detailBound, followedBound int }{
		{details: 12, detailBound: 2},
		{followed: 70, followedBound: 9},
		{details: 1, followed: 14, detailBound: 1, followedBound: 2},
		{details: 10, followed: 6, detailBound: 2, followedBound: 3},
	} {
		t.Run(fmt.Sprintf("%d details, %d followed", tt.details, tt.followed), func(t *testing.T) {
			w := newTurnsWorld(t)
			running := func(p *PullRequest) { p.Checks = CheckRollup{State: RollupPending, Total: 1, Pending: 1} }
			details, followed := waits{}, waits{}
			var open []PullRequest
			for n := 100; n < 100+tt.details; n++ {
				p := w.know(n, false, running)
				w.s.putFull(fullKey{"o/r", n}, FullPullRequest{PullRequest: p, FetchedAt: w.clk.now()})
				open, details[p.ID] = append(open, p), 0
			}
			for n := 200; n < 200+tt.followed; n++ {
				// One is gone and, as nothing says so, read on.
				followed[w.know(n, n == 200, running).ID] = 0
			}
			for i := range 20 {
				for _, p := range open {
					w.clk.advance(time.Millisecond)
					w.s.touchHot(fullKey{"o/r", p.Number}, p, false)
				}
				for n := 200; n < 200+tt.followed; n++ {
					w.clk.advance(time.Millisecond)
					w.read(t, n)
				}
				w.clk.advance(DefaultHotPollInterval)
				from := w.f.ncalls()
				w.s.hotPoll(context.Background())
				wantOps(t, "a fast poll", w.f.opsSince(from), "PullRequestHot")
				ids := w.lastIDs("ids")
				if len(ids) != min(tt.details+tt.followed, maxHotPRs) {
					t.Fatalf("fast poll %d asks for %v", i, ids)
				}
				details.polled(t, i, ids, tt.detailBound)
				followed.polled(t, i, ids, tt.followedBound)
			}
		})
	}
}

// Those that a poll asks for only now and then cost nothing besides: what it said holds until
// their next turn, so neither the checks are read again nor is a poll brought forward.
func TestFollowedInTurnsCostNoRequests(t *testing.T) {
	const followed = 2*followMax + 5 // three polls
	g, t0 := changeDrivenWorld()
	f, clk := (&fakeRunner{}).serve(g), &testClock{}
	s := startHotStore(t, f, nil, func(o *Options) {
		o.Now = clk.now
		o.MinGap, o.UserGap = time.Millisecond, time.Millisecond
		o.PollInterval, o.HotPollInterval = time.Minute, 1000*time.Hour
	})
	pollOnce(t, s, f)
	ctx := context.Background()
	for n := 100; n < 100+followed; n++ {
		p := fakePR(turnsID(n), "o/r", n, t0)
		g.addPR(p)
		s.records.observe(fullKey{}, readAnswer(p, s.reqSeq.Add(1), clk.now()))
	}
	readAll := func() {
		t.Helper()
		for n := 100; n < 100+followed; n++ {
			if _, err := s.PullRequestSummary(ctx, "o/r", n); err != nil {
				t.Fatal(err)
			}
			if d, err := s.PullRequestChecks(ctx, "o/r", n); err != nil || d.LastError != "" {
				t.Fatalf("checks: %v %s", err, d.LastError)
			}
		}
	}
	readAll()
	if n := f.count("Checks"); n != followed {
		t.Fatalf("%d requests for the checks of %d", n, followed)
	}
	from := f.ncalls()
	nothingElse := func(polls int) {
		t.Helper()
		ops := f.opsSince(from)
		if i := slices.IndexFunc(ops, func(op string) bool { return op != "Poll" }); i >= 0 || len(ops) != polls {
			t.Fatalf("%d requests in %d polls, with %v", len(ops), polls, slices.Compact(slices.Sorted(slices.Values(ops))))
		}
		s.mu.Lock()
		defer s.mu.Unlock()
		if next := s.pollNext.Sub(clk.now()); next <= pollDebounce {
			t.Fatalf("a poll is due in %s", next)
		}
	}
	for i := range 4 {
		clk.advance(time.Minute)
		pollOnce(t, s, f)
		readAll()
		nothingElse(i + 1)
	}
	// Who comes back after the lease is told what the polls said until then.
	for range 5 {
		clk.advance(time.Minute)
		pollOnce(t, s, f)
	}
	clk.advance(time.Second)
	for n := 100; n < 100+followed; n++ {
		if _, err := s.PullRequestSummary(ctx, "o/r", n); err != nil {
			t.Fatal(err)
		}
	}
	nothingElse(9)

	// News of one still comes with its turn, and has its checks read.
	last := 100 + followed - 1
	g.edit(turnsID(last), func(p *PullRequest) { p.Checks = CheckRollup{State: RollupFailure, Total: 3, Passed: 2, Failed: 1} })
	for range 3 {
		clk.advance(time.Minute)
		pollOnce(t, s, f)
	}
	if d, err := s.PullRequestChecks(ctx, "o/r", last); err != nil || d.PullRequest.Checks.State != RollupFailure {
		t.Errorf("after its turn: %+v %v", d.PullRequest.Checks, err)
	}
	if n := f.count("Checks"); n != followed+1 {
		t.Errorf("%d requests for checks, want %d", n, followed+1)
	}
}

// One that this store has written to is in every poll while its mark lasts, also when nobody
// reads it, and the turns go on in the places it leaves.
func TestFollowedLeavePlacesForMarks(t *testing.T) {
	w, waits := newTurnsWorld(t), waits{}
	const written = 99
	p := w.know(written, false, nil)
	w.s.marks.set(fullKey{"o/r", written}, p.ID, stateLists, nil, polledLists{}, w.clk.now())
	for n := 100; n < 100+2*followMax-1; n++ {
		w.know(n, false, nil)
		waits[turnsID(n)] = 0
	}
	for i := range 6 {
		for id := range waits {
			w.read(t, w.g.prs[id].Number)
		}
		asked := w.poll(t, false)
		if !slices.Contains(asked, p.ID) {
			t.Fatalf("poll %d did not ask for the one written to", i)
		}
		waits.polled(t, i, asked, 3)
	}
}
