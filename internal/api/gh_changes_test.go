package api

import (
	"testing"

	"google.golang.org/protobuf/proto"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
)

func TestPullRequestChangeToProto(t *testing.T) {
	pending := gh.CheckRollup{State: gh.RollupPending, Total: 2, Pending: 2}
	failed := gh.CheckRollup{State: gh.RollupFailure, Total: 2, Passed: 1, Failed: 1}
	// Every value set: only the kind's own reach the message.
	all := gh.Change{
		OldState: gh.PullRequestOpen, NewState: gh.PullRequestMerged, OldHeadSHA: "a", NewHeadSHA: "b",
		OldChecks: pending, NewChecks: failed, OldReviewDecision: gh.ReviewRequired, NewReviewDecision: gh.ReviewApproved,
		OldCount: 1, NewCount: 3, Requested: []string{"octocat", "org/team"}, Viewer: true,
		OldDraft: true, NewDraft: false, OldTitle: "WIP", NewTitle: "Done",
	}
	tests := []struct {
		kind gh.ChangeKind
		want *v1.PullRequestChange
	}{
		{gh.ChangeAppeared, &v1.PullRequestChange{Kind: v1.PullRequestChangeKind_PULL_REQUEST_CHANGE_KIND_APPEARED}},
		{gh.ChangeMerged, &v1.PullRequestChange{Kind: v1.PullRequestChangeKind_PULL_REQUEST_CHANGE_KIND_MERGED,
			OldState: v1.PullRequestState_PULL_REQUEST_STATE_OPEN, NewState: v1.PullRequestState_PULL_REQUEST_STATE_MERGED}},
		{gh.ChangeClosed, &v1.PullRequestChange{Kind: v1.PullRequestChangeKind_PULL_REQUEST_CHANGE_KIND_CLOSED,
			OldState: v1.PullRequestState_PULL_REQUEST_STATE_OPEN, NewState: v1.PullRequestState_PULL_REQUEST_STATE_MERGED}},
		{gh.ChangeReopened, &v1.PullRequestChange{Kind: v1.PullRequestChangeKind_PULL_REQUEST_CHANGE_KIND_REOPENED,
			OldState: v1.PullRequestState_PULL_REQUEST_STATE_OPEN, NewState: v1.PullRequestState_PULL_REQUEST_STATE_MERGED}},
		{gh.ChangeHeadPushed, &v1.PullRequestChange{Kind: v1.PullRequestChangeKind_PULL_REQUEST_CHANGE_KIND_HEAD_PUSHED, OldHeadSha: "a", NewHeadSha: "b"}},
		{gh.ChangeChecks, &v1.PullRequestChange{Kind: v1.PullRequestChangeKind_PULL_REQUEST_CHANGE_KIND_CHECKS,
			OldChecks: rollupToProto(pending), NewChecks: rollupToProto(failed)}},
		{gh.ChangeReviewDecision, &v1.PullRequestChange{Kind: v1.PullRequestChangeKind_PULL_REQUEST_CHANGE_KIND_REVIEW_DECISION,
			OldReviewDecision: v1.ReviewDecision_REVIEW_DECISION_REVIEW_REQUIRED, NewReviewDecision: v1.ReviewDecision_REVIEW_DECISION_APPROVED}},
		{gh.ChangeReviews, &v1.PullRequestChange{Kind: v1.PullRequestChangeKind_PULL_REQUEST_CHANGE_KIND_REVIEWS, OldCount: 1, NewCount: 3}},
		{gh.ChangeComments, &v1.PullRequestChange{Kind: v1.PullRequestChangeKind_PULL_REQUEST_CHANGE_KIND_COMMENTS, OldCount: 1, NewCount: 3}},
		{gh.ChangeReviewRequested, &v1.PullRequestChange{Kind: v1.PullRequestChangeKind_PULL_REQUEST_CHANGE_KIND_REVIEW_REQUESTED,
			Requested: []string{"octocat", "org/team"}, ViewerRequested: true}},
		{gh.ChangeDraft, &v1.PullRequestChange{Kind: v1.PullRequestChangeKind_PULL_REQUEST_CHANGE_KIND_DRAFT, OldDraft: true}},
		{gh.ChangeTitle, &v1.PullRequestChange{Kind: v1.PullRequestChangeKind_PULL_REQUEST_CHANGE_KIND_TITLE, OldTitle: "WIP", NewTitle: "Done"}},
	}
	if len(tests) != len(gh.ChangeKinds) || len(v1.PullRequestChangeKind_name)-1 != len(gh.ChangeKinds) {
		t.Errorf("%d cases and %d proto kinds for %d kinds", len(tests), len(v1.PullRequestChangeKind_name)-1, len(gh.ChangeKinds))
	}
	for _, tt := range tests {
		t.Run(string(tt.kind), func(t *testing.T) {
			c := all
			c.Kind = tt.kind
			if got := pullRequestChangeToProto(c); !proto.Equal(got, tt.want) {
				t.Errorf("got  %v\nwant %v", got, tt.want)
			}
		})
	}
}

// changedEvent is a checks change on an open pull request.
func changedEvent() gh.PullRequestChanged {
	pr := gh.PullRequest{
		ID: "PR_1", Number: 7, Title: "Fix the login redirect", Repo: "o/r", HeadRef: "cf/login", HeadSHA: "abc",
		URL: "https://github.com/o/r/pull/7", State: gh.PullRequestOpen, Comments: 2,
		Checks: gh.CheckRollup{State: gh.RollupSuccess, Total: 2, Passed: 2},
	}
	return gh.PullRequestChanged{Slug: "o/r", Number: 7, URL: pr.URL, HeadRef: pr.HeadRef, PullRequest: pr, Changes: []gh.Change{{
		Kind: gh.ChangeChecks, OldChecks: gh.CheckRollup{State: gh.RollupPending, Total: 2, Passed: 1, Pending: 1}, NewChecks: pr.Checks,
	}}}
}

// Clients get the row the store shows (Shown: the user's own close laid over the poll's
// open row), not the one its diff used; an event without Shown sends PullRequest.
func TestPullRequestChangedSendsShownRow(t *testing.T) {
	shown := changedEvent()
	shown.Shown = shown.PullRequest
	shown.Shown.State = gh.PullRequestClosed
	tests := []struct {
		name string
		e    gh.PullRequestChanged
		want v1.PullRequestState
	}{
		{"shown", shown, v1.PullRequestState_PULL_REQUEST_STATE_CLOSED},
		{"no shown", changedEvent(), v1.PullRequestState_PULL_REQUEST_STATE_OPEN},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			p := ghPullRequestChangedEvent(tt.e).GetPullRequestChanged().GetPullRequest()
			if p.GetState() != tt.want || p.GetTitle() != "Fix the login redirect" {
				t.Errorf("pull request = %v, want state %v", p, tt.want)
			}
		})
	}
}
