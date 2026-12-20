package gh

import (
	"context"
	"encoding/json"
	"reflect"
	"sync"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
)

// A check that waited and now runs changes no count. Whichever read sees it, the detail or the
// checks alone, the other shows it too and its readers are told.
func TestCheckRowsAgreeAcrossReads(t *testing.T) {
	tests := map[string]struct {
		// read is the one that sees the change.
		read func(t *testing.T, w followWorld)
	}{
		"the detail is refreshed": {func(t *testing.T, w followWorld) {
			w.clk.advance(time.Second)
			if _, err := w.s.FullPullRequest(context.Background(), "o/r", 9, true); err != nil {
				t.Fatal(err)
			}
		}},
		"the checks are read": {func(t *testing.T, w followWorld) {
			w.clk.advance(w.s.opts.DetailTTL) // while they run, an old copy is read again
			wantOps(t, "the checks", w.asked(func() { w.checks(t) }), "Checks")
		}},
	}
	for name, tt := range tests {
		t.Run(name, func(t *testing.T) {
			w := newFollowWorld(t)
			w.g.mu.Lock()
			w.g.detail.named = true
			w.g.mu.Unlock()
			w.g.setCheckStatus("QUEUED")
			w.g.edit("PR_x", func(p *PullRequest) { p.Checks = CheckRollup{State: RollupPending, Total: 1, Pending: 1} })
			detail := func() FullPullRequest {
				t.Helper()
				d, err := w.s.FullPullRequest(context.Background(), "o/r", 9, false)
				if err != nil || len(d.Checks) != 1 {
					t.Fatalf("detail: %+v, %v", d.Checks, err)
				}
				return d
			}
			if d, c := detail(), w.checks(t); d.Checks[0].Status != StatusQueued || len(c.Checks) != 1 || c.Checks[0].Status != StatusQueued {
				t.Fatalf("before: detail %+v, checks %+v", d.Checks, c.Checks)
			}

			followers := bus.Subscribe[PullRequestUpdated](w.b, 64)
			defer followers.Close()
			details := bus.Subscribe[PullRequestDetailUpdated](w.b, 64)
			defer details.Close()
			w.g.setCheckStatus("IN_PROGRESS")
			tt.read(t, w)

			told := map[string]bool{}
			for range len(followers.C()) {
				if e := <-followers.C(); e.Slug == "o/r" && e.Number == 9 {
					told["checks"] = true
				}
			}
			for range len(details.C()) {
				if e := <-details.C(); e.Slug == "o/r" && e.Number == 9 && !e.Unchanged {
					told["detail"] = true
				}
			}
			if !told["checks"] || !told["detail"] {
				t.Errorf("told %v, want the checks and the detail", told)
			}
			var c PullRequestDetail
			wantOps(t, "the checks after", w.asked(func() { c = w.checks(t) }))
			if d := detail(); d.Checks[0].Status != StatusInProgress || c.Checks[0].Status != StatusInProgress {
				t.Errorf("after: detail %s, checks %s", d.Checks[0].Status, c.Checks[0].Status)
			}
		})
	}
}

// The rows held are those of the latest request, never of a commit that is no longer the
// head once the head's own are there. The request answers with what is held after it: its own
// rows, or those that won over them, as complete as they are and with why not.
func TestCheckRowsLand(t *testing.T) {
	k := fullKey{"o/r", 1}
	rows := func(head string, seq uint64, status CheckStatus) checksCopy {
		return checksCopy{head: head, seq: seq, runs: []CheckRun{{Name: "ci", Status: status}}}
	}
	incomplete := func(c checksCopy) checksCopy { c.truncated, c.err = true, "boom"; return c }
	const held, next = "held", "next"
	tests := map[string]struct {
		held, next  checksCopy
		head        string // the pull request's, as its record has it
		lands, news bool
		answers     string // which of the two the request of next answers with
	}{
		"a later answer":                          {rows("a", 1, StatusQueued), rows("a", 2, StatusInProgress), "a", true, true, next},
		"a later answer, the same rows":           {rows("a", 1, StatusQueued), rows("a", 2, StatusQueued), "a", true, false, next},
		"an earlier answer":                       {rows("a", 2, StatusInProgress), rows("a", 1, StatusQueued), "a", false, false, held},
		"an earlier answer, the later incomplete": {incomplete(rows("a", 2, StatusInProgress)), rows("a", 1, StatusQueued), "a", false, false, held},
		"the old head's, asked for later":         {rows("b", 2, StatusQueued), rows("a", 3, StatusInProgress), "b", false, false, held},
		"the old head's, none of the new":         {rows("a", 1, StatusQueued), rows("a", 2, StatusInProgress), "b", true, true, next},
		"the new head":                            {rows("a", 1, StatusQueued), rows("b", 2, StatusQueued), "b", true, true, next},
		"the new head, asked for earlier":         {rows("a", 3, StatusQueued), rows("b", 2, StatusQueued), "b", true, true, next},
		"a late answer from the old head":         {rows("b", 3, StatusQueued), rows("a", 2, StatusInProgress), "b", false, false, held},
		"two commits, neither the head":           {rows("c", 3, StatusQueued), rows("a", 2, StatusInProgress), "b", false, false, next},
		"a job run again":                         {rows("a", 1, StatusCompleted), func() checksCopy { c := rows("a", 2, StatusCompleted); c.runs[0].ID = "again"; return c }(), "a", true, true, next},
		"incomplete now":                          {rows("a", 1, StatusQueued), incomplete(rows("a", 2, StatusQueued)), "a", true, true, next},
	}
	for name, tt := range tests {
		t.Run(name, func(t *testing.T) {
			var c checksCache
			c.land(k, tt.held, tt.head)
			now, news := c.land(k, tt.next, tt.head)
			got, _ := c.get(k)
			if lands := got.seq == tt.next.seq; lands != tt.lands || news != tt.news {
				t.Errorf("landed %v, news %v; want %v, %v", lands, news, tt.lands, tt.news)
			}
			want := map[string]checksCopy{held: tt.held, next: tt.next}[tt.answers]
			if now.used = 0; !reflect.DeepEqual(now, want) {
				t.Errorf("answers with %+v, want the %s rows %+v", now, tt.answers, want)
			}
		})
	}
}

// A push that is told of while the checks are read: what comes back is of the commit
// before, so the read asks once more, for the new commit's, and never shows the old ones as
// the pull request's now.
func TestCheckRowsAfterAPushMeanwhile(t *testing.T) {
	w := newFollowWorld(t)
	w.checks(t)
	w.clk.advance(confirmedMaxAge)
	answer := answerPullRequest(w.g)
	got, release := make(chan struct{}), make(chan struct{})
	var hold sync.Once
	w.f.setDoc(func(op, doc string, vars map[string]any) (json.RawMessage, error) {
		data, err := answer(op, doc, vars)
		if op == "Checks" {
			hold.Do(func() {
				close(got)
				<-release
			})
		}
		return data, err
	})
	type result struct {
		d   PullRequestDetail
		err error
	}
	done := make(chan result, 1)
	go func() {
		d, err := w.s.PullRequestChecks(context.Background(), "o/r", 9)
		done <- result{d, err}
	}()
	<-got
	var pushed PullRequest
	w.g.edit("PR_x", func(p *PullRequest) {
		p.HeadSHA, p.UpdatedAt, p.Checks = "pushed", w.t0.Add(time.Hour), w.pendingOf(1)
		pushed = *p
	})
	w.s.records.observe(fullKey{}, readAnswer(pushed, w.s.reqSeq.Add(1), w.clk.now())) // as a poll tells it
	close(release)
	r := <-done
	if r.err != nil || r.d.PullRequest.HeadSHA != "pushed" || len(r.d.Checks) != 1 || r.d.Checks[0].Name != "ci-1-of-12" {
		t.Errorf("the checks read over a push: %+v, %v", r.d, r.err)
	}
}

// GitHub lists the first check of a new commit between a poll's fingerprints and its read of
// the pull requests, which it reads for their mergeability. Whoever reads the checks next gets
// them, not the rows from before beside the new counts.
func TestCheckRowsAfterThePollReadTheCounts(t *testing.T) {
	ctx := context.Background()
	reads := map[string]struct {
		rows func(t *testing.T, s *Store) ([]CheckRun, CheckRollup)
	}{
		"the lightweight read": {func(t *testing.T, s *Store) ([]CheckRun, CheckRollup) {
			d, err := s.PullRequest(ctx, "o/r", 9)
			if err != nil {
				t.Fatal(err)
			}
			return d.Checks, d.PullRequest.Checks
		}},
		"the detail": {func(t *testing.T, s *Store) ([]CheckRun, CheckRollup) {
			d, err := s.FullPullRequest(ctx, "o/r", 9, false)
			if err == nil && d.Refreshing { // an old copy says that a newer one is on its way
				d, err = s.FullPullRequest(ctx, "o/r", 9, true)
			}
			if err != nil {
				t.Fatal(err)
			}
			return d.Checks, d.PullRequest.Checks
		}},
	}
	for name, tt := range reads {
		t.Run(name, func(t *testing.T) {
			w := newFollowWorld(t)
			w.g.mu.Lock()
			w.g.detail.named = true
			w.g.mu.Unlock()
			w.g.edit("PR_x", func(p *PullRequest) {
				p.Checks, p.Mergeable, p.MergeStateStatus = CheckRollup{}, MergeableUnknown, "UNKNOWN"
			})
			one := CheckRollup{State: RollupPending, Total: 1, Pending: 1}
			w.f.setDoc(w.g.respond)
			w.summary(t, 9) // the polls ask for it
			if rows, counts := tt.rows(t, w.s); len(rows) != 0 || counts != (CheckRollup{}) {
				t.Fatalf("before: %+v, %+v", rows, counts)
			}
			w.f.setDoc(func(op, doc string, vars map[string]any) (json.RawMessage, error) {
				if op == "PullRequestDetails" {
					w.g.edit("PR_x", func(p *PullRequest) { p.Checks = one })
				}
				return w.g.respond(op, doc, vars)
			})
			pollOnce(t, w.s, w.f)
			if p := w.summary(t, 9); p.Checks != one {
				t.Fatalf("the poll told of %+v, want %+v", p.Checks, one)
			}
			if rows, counts := tt.rows(t, w.s); len(rows) != 1 || counts != one {
				t.Errorf("after: %d rows beside %+v, want the one that is counted", len(rows), counts)
			}
		})
	}
}
