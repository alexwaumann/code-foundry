package gh

import (
	"context"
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
// head once the head's own are there.
func TestCheckRowsLand(t *testing.T) {
	k := fullKey{"o/r", 1}
	rows := func(head string, seq uint64, status CheckStatus) checksCopy {
		return checksCopy{head: head, seq: seq, runs: []CheckRun{{Name: "ci", Status: status}}}
	}
	tests := map[string]struct {
		held, next  checksCopy
		head        string // the pull request's, as its record has it
		lands, news bool
	}{
		"a later answer":                  {rows("a", 1, StatusQueued), rows("a", 2, StatusInProgress), "a", true, true},
		"a later answer, the same rows":   {rows("a", 1, StatusQueued), rows("a", 2, StatusQueued), "a", true, false},
		"an earlier answer":               {rows("a", 2, StatusQueued), rows("a", 1, StatusInProgress), "a", false, false},
		"the old head's, asked for later": {rows("b", 2, StatusQueued), rows("a", 3, StatusInProgress), "b", false, false},
		"the old head's, none of the new": {rows("a", 1, StatusQueued), rows("a", 2, StatusInProgress), "b", true, true},
		"the new head":                    {rows("a", 1, StatusQueued), rows("b", 2, StatusQueued), "b", true, true},
		"a late answer from the old head": {rows("b", 3, StatusQueued), rows("a", 2, StatusInProgress), "b", false, false},
		"incomplete now":                  {rows("a", 1, StatusQueued), func() checksCopy { c := rows("a", 2, StatusQueued); c.truncated, c.err = true, "boom"; return c }(), "a", true, true},
	}
	for name, tt := range tests {
		t.Run(name, func(t *testing.T) {
			var c checksCache
			c.land(k, tt.held, tt.head)
			news := c.land(k, tt.next, tt.head)
			got, _ := c.get(k)
			if lands := got.seq == tt.next.seq; lands != tt.lands || news != tt.news {
				t.Errorf("landed %v, news %v; want %v, %v", lands, news, tt.lands, tt.news)
			}
		})
	}
}
