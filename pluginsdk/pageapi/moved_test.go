package pageapi

import (
	"slices"
	"strings"
	"testing"
)

// A move is from a place that there is no more to one that there is, as is all that was below it.
func TestMoves(t *testing.T) {
	for name := range moves {
		op, ok := Lookup(name)
		if !ok || len(op.Moves()) == 0 {
			t.Errorf("%s has moves and is no operation", name)
			continue
		}
		paths := op.Paths()
		for _, m := range op.Moves() {
			if slices.Contains(paths, m.Was) {
				t.Errorf("%s: %s is still there", name, m.Was)
			}
			if len(m.Now) == 0 {
				t.Errorf("%s: %s is nowhere", name, m.Was)
			}
			for _, now := range m.Now {
				if !slices.Contains(paths, now) {
					t.Errorf("%s: %s is not at %s", name, m.Was, now)
				}
			}
		}
	}
}

func TestMoved(t *testing.T) {
	for was, want := range map[string]string{
		"detail.pullRequest":              "detail.summary detail.commit",
		"detail.pullRequest.title":        "detail.summary.title",
		"detail.pullRequest.updatedAt":    "detail.summary.updatedAt",
		"detail.pullRequest.headSha":      "detail.commit.headSha",
		"detail.pullRequest.checks":       "detail.commit.checks",
		"detail.pullRequest.checks.state": "detail.commit.checks.state",
		"detail.checks":                   "detail.commit.checkRuns",
		"detail.checks.name":              "detail.commit.checkRuns.name",
		"detail.checksTruncated":          "detail.commit.checkRunsTruncated",
		"detail.commits.sha":              "detail.commit.commits.sha",
		"detail.commitCount":              "detail.commit.commitCount",
		"detail.pullRequests":             "",
		"detail.commit":                   "",
		"detail.body":                     "",
		"detail":                          "",
		"":                                "",
	} {
		if got := strings.Join(PRDetail.Moved(was), " "); got != want {
			t.Errorf("%s is at %q, want %q", was, got, want)
		}
	}
	if got := PRSummary.Moved("detail.checks"); got != nil {
		t.Errorf("something of pr.summary is at %q", got)
	}
}
