package command

import (
	"testing"
	"time"

	"google.golang.org/protobuf/types/known/timestamppb"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// A pull request that changed a moment ago has no checks yet; one that has had time for them, or
// takes none any more, has no checks. The field and the text say the same.
func TestChecksMayAppear(t *testing.T) {
	const open, merged = v1.PullRequestState_PULL_REQUEST_STATE_OPEN, v1.PullRequestState_PULL_REQUEST_STATE_MERGED
	now := time.Date(2026, 12, 22, 10, 0, 0, 0, time.UTC)
	some := pageapi.Checks{CheckRollup: pageapi.CheckRollup{State: "pending", Total: 1, Pending: 1}}
	for _, tt := range []struct {
		name   string
		state  v1.PullRequestState
		ago    time.Duration
		checks pageapi.Checks
		still  time.Duration // from now to MayAppearUntil, 0 for none
		want   string
	}{
		{"seconds ago", open, 12 * time.Second, pageapi.Checks{}, 108 * time.Second, "no checks yet: the pull request changed 12s ago, and GitHub can take a minute to list them"},
		{"over a minute ago", open, 65 * time.Second, pageapi.Checks{}, 55 * time.Second, "no checks yet: the pull request changed 1m 05s ago, and GitHub can take a minute to list them"},
		{"GitHub's clock is ahead", open, -3 * time.Second, pageapi.Checks{}, 123 * time.Second, "no checks yet: the pull request changed 1s ago, and GitHub can take a minute to list them"},
		{"two minutes ago", open, 2 * time.Minute, pageapi.Checks{}, 0, "no checks"},
		{"merged", merged, 12 * time.Second, pageapi.Checks{}, 0, "no checks"},
		{"has some", open, 12 * time.Second, some, 0, "pending: 1 pending (not listed yet)"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			c := tt.checks
			c.MayAppearUntil = ChecksMayAppearUntil(c, &v1.PullRequest{State: tt.state, UpdatedAt: timestamppb.New(now.Add(-tt.ago))}, now)
			var want time.Time
			if tt.still != 0 {
				want = now.Add(tt.still)
			}
			if !c.MayAppearUntil.Equal(want) {
				t.Errorf("until %v, want %v", c.MayAppearUntil, want)
			}
			if got := countsLine(c, now); got != tt.want {
				t.Errorf("got %q, want %q", got, tt.want)
			}
		})
	}
	if got := ChecksMayAppearUntil(pageapi.Checks{}, &v1.PullRequest{State: open}, now); !got.IsZero() {
		t.Errorf("of one whose last change is not known: %v", got)
	}
}
