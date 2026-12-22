package command

import (
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// A pull request that changed a moment ago has no checks yet; one that has had time for them, or
// takes none any more, has no checks.
func TestNoChecksLine(t *testing.T) {
	now := time.Date(2026, 12, 22, 10, 0, 0, 0, time.UTC)
	for _, tt := range []struct {
		name, state string
		updated     time.Time
		want        string
	}{
		{"seconds ago", "open", now.Add(-12 * time.Second), "no checks yet: the pull request changed 12s ago, and GitHub can take a minute to list them"},
		{"over a minute ago", "open", now.Add(-65 * time.Second), "no checks yet: the pull request changed 1m 05s ago, and GitHub can take a minute to list them"},
		{"GitHub's clock is ahead", "open", now.Add(3 * time.Second), "no checks yet: the pull request changed 1s ago, and GitHub can take a minute to list them"},
		{"two minutes ago", "open", now.Add(-2 * time.Minute), "no checks"},
		{"merged", "merged", now.Add(-12 * time.Second), "no checks"},
		{"not known", "", time.Time{}, "no checks"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			if got := noChecksLine(pageapi.PullRequest{State: pageapi.PullRequestState(tt.state), UpdatedAt: tt.updated}, now); got != tt.want {
				t.Errorf("got %q, want %q", got, tt.want)
			}
		})
	}
}
