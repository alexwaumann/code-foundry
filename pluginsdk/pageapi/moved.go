package pageapi

import "strings"

// Move is a part of a result that has another place than in an earlier version, for which
// pages were written.
type Move struct {
	// Was is the path that a page may still ask for or read.
	Was string `json:"was"`
	// Now is where it is. A part that was split has several: what is below Was and has no Move
	// of its own is in the first.
	Now []string `json:"now"`
}

// moves are what moved in the results, by operation. Nothing is at an old place any more: an
// older page could take what is there for what it was. It is told the new place instead.
var moves = map[string][]Move{
	"pr.detail": {
		{"detail.pullRequest", []string{"detail.summary", "detail.commit"}},
		{"detail.pullRequest.headSha", []string{"detail.commit.headSha"}},
		{"detail.pullRequest.baseSha", []string{"detail.commit.baseSha"}},
		{"detail.pullRequest.checks", []string{"detail.commit.checks"}},
		{"detail.pullRequest.mergeable", []string{"detail.commit.mergeable"}},
		{"detail.pullRequest.mergeStateStatus", []string{"detail.commit.mergeStateStatus"}},
		{"detail.pullRequest.additions", []string{"detail.commit.additions"}},
		{"detail.pullRequest.deletions", []string{"detail.commit.deletions"}},
		{"detail.pullRequest.changedFiles", []string{"detail.commit.changedFiles"}},
		{"detail.checks", []string{"detail.commit.checkRuns"}},
		{"detail.checksTruncated", []string{"detail.commit.checkRunsTruncated"}},
		{"detail.commits", []string{"detail.commit.commits"}},
		{"detail.commitCount", []string{"detail.commit.commitCount"}},
	},
}

// Moves are what has another place in the operation's result than in an earlier version.
func (o Operation) Moves() []Move { return moves[o.Name] }

// Moved is where the field at path of an earlier result is now, nil if none is known to have
// moved. It does not say whether the earlier result had such a field.
func (o Operation) Moved(path string) (now []string) {
	longest := -1
	for _, m := range o.Moves() {
		below, ok := strings.CutPrefix(path, m.Was)
		if !ok || len(m.Was) <= longest || (below != "" && below[0] != '.') {
			continue
		}
		longest, now = len(m.Was), m.Now
		if below != "" {
			now = []string{m.Now[0] + below}
		}
	}
	return now
}
