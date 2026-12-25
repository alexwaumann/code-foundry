package gh

import (
	"slices"
	"testing"
	"time"
)

// What a pull request waits for and needs of the viewer, worst first.
func TestStatusAndNeeds(t *testing.T) {
	const viewer, head, old = "me", "0000000000000000000000000000000000000002", "0000000000000000000000000000000000000001"
	open := func(change ...func(*PullRequest)) PullRequest {
		p := PullRequest{ID: "PR_1", Number: 1, Repo: "o/r", Author: "someone", State: PullRequestOpen, HeadSHA: head,
			Mergeable: MergeableMergeable, MergeStateStatus: "CLEAN", Checks: CheckRollup{State: RollupSuccess, Total: 1, Passed: 1}, ReviewCommits: true}
		for _, c := range change {
			c(&p)
		}
		return p
	}
	mine := func(p *PullRequest) { p.Author = "Me" }
	review := func(author, state, sha string) func(*PullRequest) {
		return func(p *PullRequest) {
			p.LatestReviews = append(p.LatestReviews, Review{Author: author, State: state, CommitSHA: sha})
		}
	}
	requests := func(r ...string) func(*PullRequest) { return func(p *PullRequest) { p.ReviewRequests = r } }
	decision := func(d ReviewDecision) func(*PullRequest) { return func(p *PullRequest) { p.ReviewDecision = d } }
	merge := func(s MergeStateStatus) func(*PullRequest) { return func(p *PullRequest) { p.MergeStateStatus = s } }
	checks := func(c CheckRollup) func(*PullRequest) { return func(p *PullRequest) { p.Checks = c } }
	failing := checks(CheckRollup{State: RollupFailure, Total: 2, Failed: 1, Passed: 1})
	running := checks(CheckRollup{State: RollupPending, Total: 2, Pending: 1, Passed: 1})
	draft := func(p *PullRequest) { p.Draft = true }
	conflict := func(p *PullRequest) { p.Mergeable = MergeableConflicting }
	total := func(n int) func(*PullRequest) { return func(p *PullRequest) { p.ReviewRequestsTotal = &n } }
	needs := func(n ...Need) []Need { return n }

	for _, tc := range []struct {
		name      string
		pr        PullRequest
		requested bool
		status    PullRequestStatus
		needs     []Need
	}{
		{"merged: nothing", open(mine, func(p *PullRequest) { p.State = PullRequestMerged }), false, "", nil},
		{"not read yet: no status, nothing of the author", open(mine, conflict, func(p *PullRequest) { p.Partial = true }), false, "", nil},
		{"not read yet, in the search: requested", open(func(p *PullRequest) { p.Partial = true }), true, "", needs(Need{Kind: NeedReview, Reason: ReasonRequested})},

		{"own, conflicts and failing checks and changes: all, worst first", open(mine, conflict, failing, review("a", "CHANGES_REQUESTED", head)),
			false, StatusConflicts, needs(Need{Kind: NeedConflicts}, Need{Kind: NeedChecks}, Need{Kind: NeedChanges})},
		{"own, dirty is conflicts", open(mine, merge("DIRTY")), false, StatusConflicts, needs(Need{Kind: NeedConflicts})},
		{"own, changes by decision", open(mine, decision(ReviewChangesRequested), merge("BLOCKED")), false, StatusChangesRequested,
			needs(Need{Kind: NeedChanges})},
		{"own, changes where no review is required: a latest review says so", open(mine, review("a", "CHANGES_REQUESTED", head)),
			false, StatusChangesRequested, needs(Need{Kind: NeedChanges})},
		{"own, pushed since the changes were asked for: still needed, and says so", open(mine, review("a", "CHANGES_REQUESTED", old)),
			false, StatusChangesRequested, needs(Need{Kind: NeedChanges, PushedSince: true})},
		{"own, one of two on the head: not pushed since", open(mine, review("a", "CHANGES_REQUESTED", old), review("b", "CHANGES_REQUESTED", head)),
			false, StatusChangesRequested, needs(Need{Kind: NeedChanges})},
		{"own, a review without its commit: not pushed since", open(mine, review("a", "CHANGES_REQUESTED", "")),
			false, StatusChangesRequested, needs(Need{Kind: NeedChanges})},
		{"own, behind", open(mine, merge("BEHIND")), false, StatusBehind, needs(Need{Kind: NeedBehind})},
		{"own, blocked by nothing else", open(mine, merge("BLOCKED"), requests("x")), false, StatusBlocked, needs(Need{Kind: NeedBlocked})},
		{"own, blocked for a required review: awaiting it", open(mine, merge("BLOCKED"), decision(ReviewRequired), requests("x")),
			false, StatusAwaitingReview, nil},
		{"own, blocked while checks run", open(mine, merge("BLOCKED"), running, requests("x"), decision(ReviewApproved)), false, StatusChecksRunning, nil},
		{"own draft: nothing to do", open(mine, draft, merge("DRAFT")), false, StatusDraft, nil},
		{"own draft with failing checks", open(mine, draft, failing), false, StatusChecksFailing, needs(Need{Kind: NeedChecks})},
		{"own, no reviewers", open(mine, merge("BLOCKED"), decision(ReviewRequired)), false, StatusNoReviewers, nil},
		{"own, ready", open(mine, review("a", "APPROVED", head), decision(ReviewApproved)), false, StatusReady, nil},
		{"own, ready without required reviews", open(mine, requests(), func(p *PullRequest) { p.LatestReviews = []Review{{Author: "a", State: "COMMENTED", CommitSHA: head}} }),
			false, StatusReady, nil},
		{"own, mergeability not known yet", open(mine, merge("UNKNOWN"), review("a", "APPROVED", head)), false, StatusOpen, nil},

		{"asked by name", open(requests("ME", "org/team")), false, StatusAwaitingReview, needs(Need{Kind: NeedReview, Reason: ReasonRequested})},
		{"asked by name, also a draft", open(requests("me"), draft), false, StatusDraft, needs(Need{Kind: NeedReview, Reason: ReasonRequested})},
		{"found by the search, only a team named: through it", open(requests("org/team")), true, StatusAwaitingReview,
			needs(Need{Kind: NeedReview, Reason: ReasonTeam})},
		{"found by the search, more requests than read: by name", open(requests("org/team"), total(11)), true, StatusAwaitingReview,
			needs(Need{Kind: NeedReview, Reason: ReasonRequested})},
		{"a team asked, not the viewer's: nothing", open(requests("org/team")), false, StatusAwaitingReview, nil},
		{"asked again after a review: requested", open(requests("me"), review("me", "APPROVED", old)), false, StatusAwaitingReview,
			needs(Need{Kind: NeedReview, Reason: ReasonRequested})},
		{"reviewed, new commits since", open(review("me", "APPROVED", old), decision(ReviewApproved)), false, StatusReady,
			needs(Need{Kind: NeedReview, Reason: ReasonNewCommits})},
		{"reviewed, the commit gone in a force-push", open(review("me", "COMMENTED", "")), false, StatusReady,
			needs(Need{Kind: NeedReview, Reason: ReasonNewCommits})},
		{"reviewed, dismissed on the head", open(review("me", "DISMISSED", head)), false, StatusReady,
			needs(Need{Kind: NeedReview, Reason: ReasonDismissed})},
		{"reviewed on the head", open(review("me", "APPROVED", head)), false, StatusReady, nil},
		{"reviewed, read without the reviews' commits: nothing known", open(review("me", "APPROVED", ""), func(p *PullRequest) { p.ReviewCommits = false }),
			false, StatusReady, nil},
		{"somebody else's changes requested", open(review("a", "CHANGES_REQUESTED", head)), false, StatusChangesRequested, nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := statusOf(tc.pr); got != tc.status {
				t.Errorf("status %q, want %q", got, tc.status)
			}
			if got := needsOf(tc.pr, viewer, tc.requested); !slices.Equal(got, tc.needs) {
				t.Errorf("needs %+v, want %+v", got, tc.needs)
			}
		})
	}
	// Before the viewer is known, only the search says what asks for their review.
	if got := needsOf(open(mine, conflict), "", false); got != nil {
		t.Errorf("needs of nobody: %+v", got)
	}
	if got := needsOf(open(func(p *PullRequest) { p.ReviewRequests = []string{"org/team"} }), "", true); !slices.Equal(got, needs(Need{Kind: NeedReview, Reason: ReasonRequested})) {
		t.Errorf("needs of nobody, in the search: %+v", got)
	}
}

// The search for review requests is part of what the records show: a pull request that it
// finds or loses has a new revision, and one beyond a list that GitHub cut keeps what it had.
func TestRecordsViewRequests(t *testing.T) {
	t0 := time.Date(2026, 12, 15, 12, 0, 0, 0, time.UTC)
	rs := records{}
	team := fakePR("PR_1", "o/r", 1, t0)
	team.ReviewRequests, team.Author, team.MergeStateStatus = []string{"org/team"}, "someone", "BEHIND"
	other := fakePR("PR_2", "o/r", 2, t0)
	for _, p := range []PullRequest{team, other} {
		rs.observe(fullKey{}, readAnswer(p, 1, t0))
	}
	shown := func(p PullRequest) PullRequest { s, _ := rs.get(fullKey{p.Repo, p.Number}); return s }
	before := shown(team)

	if moved := rs.view("me", []PullRequest{team}, true); len(moved) != 1 || !moved["PR_1"] {
		t.Fatalf("view moved %v, want PR_1", moved)
	}
	now := shown(team)
	if now.Revision <= before.Revision || !slices.Equal(now.Needs, []Need{{Kind: NeedReview, Reason: ReasonTeam}}) {
		t.Fatalf("after the search found it: revision %d (was %d), needs %+v", now.Revision, before.Revision, now.Needs)
	}
	if moved := rs.view("me", []PullRequest{team}, true); moved != nil {
		t.Errorf("the same view again moved %v", moved)
	}
	if moved := rs.view("me", nil, false); moved != nil || shown(team).Needs == nil {
		t.Errorf("a cut list that leaves it out: moved %v, needs %+v", moved, shown(team).Needs)
	}
	if moved := rs.view("me", nil, true); !moved["PR_1"] || shown(team).Needs != nil {
		t.Errorf("a whole list that leaves it out: moved %v, needs %+v", moved, shown(team).Needs)
	}
	if moved := rs.view("someone", nil, true); !moved["PR_1"] || moved["PR_2"] {
		t.Errorf("another viewer moved %v, want only PR_1, theirs", moved)
	}
}
