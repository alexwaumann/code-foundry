package gh

import (
	"context"
	"testing"
)

// passedRuns counts the runs that ended in success.
func passedRuns(runs []CheckRun) int {
	n := 0
	for _, r := range runs {
		if r.Status == StatusCompleted && r.Conclusion == ConclusionSuccess {
			n++
		}
	}
	return n
}

// countRuns buckets runs the way a rollup counts them.
func countRuns(runs []CheckRun) CheckRollup {
	var c CheckRollup
	for _, r := range runs {
		switch {
		case r.Status != StatusCompleted:
			c.Pending++
		case r.Conclusion == ConclusionSuccess:
			c.Passed++
		case r.Conclusion == ConclusionFailure:
			c.Failed++
		case r.Conclusion == "SKIPPED":
			c.Skipped++
		}
	}
	c.Total = len(runs)
	return c
}

// The fake's check runs are what its rollup counts, so that a pull request's page, which shows
// both, never has them disagree: read through the store, the runs of the detail and of the
// checks read add up to the counts beside them.
func TestFakeCheckRunsFollowTheRollup(t *testing.T) {
	tests := map[string]CheckRollup{
		"all passing": {State: RollupSuccess, Total: 4, Passed: 4},
		"failing":     {State: RollupFailure, Total: 4, Passed: 3, Failed: 1},
		"pending":     {State: RollupPending, Total: 4, Passed: 2, Pending: 2},
		"mixed":       {State: RollupFailure, Total: 12, Passed: 6, Failed: 2, Pending: 3, Skipped: 1},
		"no checks":   {},
	}
	for name, rollup := range tests {
		t.Run(name, func(t *testing.T) {
			w := newFollowWorld(t)
			w.g.mu.Lock()
			w.g.detail.named = true
			w.g.mu.Unlock()
			w.g.edit("PR_x", func(p *PullRequest) { p.Checks = rollup })
			w.f.setDoc(w.g.respond)

			d, err := w.s.FullPullRequest(context.Background(), "o/r", 9, true)
			if err != nil {
				t.Fatal(err)
			}
			c := w.checks(t)
			for side, got := range map[string]struct{ counts, runs CheckRollup }{
				"detail": {d.PullRequest.Checks, countRuns(d.Checks)},
				"checks": {c.PullRequest.Checks, countRuns(c.Checks)},
			} {
				counts := got.counts
				counts.State = ""
				if got.runs != counts {
					t.Errorf("%s: runs count %+v, the rollup says %+v", side, got.runs, got.counts)
				}
				if got.counts.Total != got.counts.Passed+got.counts.Failed+got.counts.Pending+got.counts.Skipped {
					t.Errorf("%s: total %d is not the sum of %+v", side, got.counts.Total, got.counts)
				}
			}
		})
	}
}
