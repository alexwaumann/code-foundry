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

// What a pull request needs is the daemon's: the text says it in its words.
func TestPullRequestNeedsText(t *testing.T) {
	p := pageapi.PullRequest{Repo: "o/r", Number: 7, Title: "Fix it", State: "open", Draft: true, Author: &pageapi.Person{Login: "kim"},
		Status: "changes-requested", Needs: []pageapi.PullRequestNeed{{Kind: "changes", PushedSince: true}, {Kind: "behind"}}}
	other := pageapi.PullRequest{Repo: "o/r", Number: 8, Title: "Plain", State: "open", Author: &pageapi.Person{Login: "sam"},
		Status: "awaiting-review", Needs: []pageapi.PullRequestNeed{{Kind: "review", Reason: "new-commits"}}}
	merged := pageapi.PullRequest{Repo: "o/r", Number: 9, Title: "Done", State: "merged", Needs: []pageapi.PullRequestNeed{}}
	if got, want := formatPullRequestList(pageapi.PullRequestList{Authenticated: true, Items: []pageapi.PullRequest{p, other, merged}}),
		"o/r#7  draft   changes-requested  needs changes (pushed since), behind  kim  Fix it\n"+
			"o/r#8  open    awaiting-review    needs review (new commits)            sam  Plain\n"+
			"o/r#9  merged  -                  -                                          Done"; got != want {
		t.Errorf("pr.list\n%s\nwant\n%s", got, want)
	}
	if got, want := formatPullRequest(pageapi.PullRequestDetail{PullRequest: other}, time.Now()), "o/r#8 Plain (open, awaiting-review)\nNeeds review (new commits)\nno checks"; got != want {
		t.Errorf("pr.get\n%q\nwant\n%q", got, want)
	}
}

// Whether it can merge is the daemon's: the text says its reason.
func TestPullRequestMergeText(t *testing.T) {
	open := pageapi.PullRequest{State: "open"}
	for _, tt := range []struct {
		p    pageapi.PullRequest
		m    pageapi.Merging
		want string
	}{
		{open, pageapi.Merging{}, ""},
		{open, pageapi.Merging{Blocker: "conflicts", Reason: "Resolve conflicts first"}, "Cannot merge: Resolve conflicts first"},
		{open, pageapi.Merging{Unknown: true, Reason: "GitHub has not worked out yet"}, "Merge: GitHub has not worked out yet"},
		{pageapi.PullRequest{State: "merged"}, pageapi.Merging{Blocker: "merged", Reason: "It is merged already"}, ""},
	} {
		if got := mergeText(tt.p, tt.m); got != tt.want {
			t.Errorf("mergeText(%v, %+v) = %q, want %q", tt.p.State, tt.m, got, tt.want)
		}
	}
}
