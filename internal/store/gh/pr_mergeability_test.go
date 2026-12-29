package gh

import "testing"

func TestMergeability(t *testing.T) {
	ready := func(f func(d *FullPullRequest)) FullPullRequest {
		d := FullPullRequest{
			PullRequest:      PullRequest{State: PullRequestOpen, BaseRef: "main", Mergeable: MergeableMergeable, MergeStateStatus: "CLEAN"},
			ViewerPermission: "WRITE",
		}
		if f != nil {
			f(&d)
		}
		return d
	}
	tests := []struct {
		name    string
		d       FullPullRequest
		blocker MergeBlocker
		unknown bool
		reason  string
	}{
		{name: "clean", d: ready(nil)},
		{name: "a check that is not required fails", d: ready(func(d *FullPullRequest) { d.PullRequest.MergeStateStatus = "UNSTABLE" })},
		{name: "hooks run at merge", d: ready(func(d *FullPullRequest) { d.PullRequest.MergeStateStatus = "HAS_HOOKS" })},
		{name: "merged", d: ready(func(d *FullPullRequest) { d.PullRequest.State = PullRequestMerged }), blocker: BlockerMerged, reason: "It is merged already"},
		{name: "closed", d: ready(func(d *FullPullRequest) { d.PullRequest.State = PullRequestClosed }), blocker: BlockerClosed, reason: "Closed pull requests cannot be merged"},
		{name: "draft", d: ready(func(d *FullPullRequest) { d.PullRequest.Draft = true }), blocker: BlockerDraft, reason: "Draft pull requests cannot be merged"},
		{name: "draft by its merge state", d: ready(func(d *FullPullRequest) { d.PullRequest.MergeStateStatus = "DRAFT" }), blocker: BlockerDraft, reason: "Draft pull requests cannot be merged"},
		{name: "a draft says so before the access", d: ready(func(d *FullPullRequest) { d.PullRequest.Draft, d.ViewerPermission = true, "READ" }), blocker: BlockerDraft, reason: "Draft pull requests cannot be merged"},
		{name: "read access", d: ready(func(d *FullPullRequest) { d.ViewerPermission = "READ" }), blocker: BlockerAccess, reason: "Merging needs write access"},
		{name: "triage access", d: ready(func(d *FullPullRequest) { d.ViewerPermission = "TRIAGE" }), blocker: BlockerAccess, reason: "Merging needs write access"},
		{name: "maintain access", d: ready(func(d *FullPullRequest) { d.ViewerPermission = "MAINTAIN" })},
		{name: "conflicting", d: ready(func(d *FullPullRequest) { d.PullRequest.Mergeable = MergeableConflicting }), blocker: BlockerConflicts, reason: "Resolve conflicts first"},
		{name: "dirty", d: ready(func(d *FullPullRequest) { d.PullRequest.MergeStateStatus = "DIRTY" }), blocker: BlockerConflicts, reason: "Resolve conflicts first"},
		{name: "behind", d: ready(func(d *FullPullRequest) { d.PullRequest.MergeStateStatus = "BEHIND" }), blocker: BlockerBehind, reason: "Behind main: this repository merges only up-to-date branches"},
		{name: "behind a base not known", d: ready(func(d *FullPullRequest) { d.PullRequest.MergeStateStatus, d.PullRequest.BaseRef = "BEHIND", "" }), blocker: BlockerBehind, reason: "Behind the base branch: this repository merges only up-to-date branches"},
		{name: "blocked", d: ready(func(d *FullPullRequest) { d.PullRequest.MergeStateStatus = "BLOCKED" }), blocker: BlockerBlocked, reason: "Blocked: required checks or reviews are missing"},
		{name: "blocked while checks run", d: ready(func(d *FullPullRequest) {
			d.PullRequest.MergeStateStatus, d.PullRequest.Checks.State = "BLOCKED", RollupPending
		}), blocker: BlockerBlocked, reason: "Checks are still running; GitHub does not allow merging yet"},
		{name: "blocked while a status is expected", d: ready(func(d *FullPullRequest) {
			d.PullRequest.MergeStateStatus, d.PullRequest.Checks.State = "BLOCKED", RollupExpected
		}), blocker: BlockerBlocked, reason: "Checks are still running; GitHub does not allow merging yet"},
		{name: "blocked with failing checks", d: ready(func(d *FullPullRequest) {
			d.PullRequest.MergeStateStatus, d.PullRequest.Checks.State = "BLOCKED", RollupError
		}), blocker: BlockerBlocked, reason: "Checks are failing; GitHub does not allow merging yet"},
		{name: "blocked on a review", d: ready(func(d *FullPullRequest) {
			d.PullRequest.MergeStateStatus, d.PullRequest.ReviewDecision = "BLOCKED", ReviewRequired
		}), blocker: BlockerBlocked, reason: "A review is required; GitHub does not allow merging yet"},
		{name: "blocked by both", d: ready(func(d *FullPullRequest) {
			d.PullRequest.MergeStateStatus, d.PullRequest.Checks.State, d.PullRequest.ReviewDecision = "BLOCKED", RollupFailure, ReviewChangesRequested
		}), blocker: BlockerBlocked, reason: "Checks are failing and changes were requested; GitHub does not allow merging yet"},
		// Passing checks and an approval say nothing of what blocks it.
		{name: "blocked with passing checks", d: ready(func(d *FullPullRequest) {
			d.PullRequest.MergeStateStatus, d.PullRequest.Checks.State, d.PullRequest.ReviewDecision = "BLOCKED", RollupSuccess, ReviewApproved
		}), blocker: BlockerBlocked, reason: "Blocked: required checks or reviews are missing"},
		// What GitHub has not said refuses nothing.
		{name: "access not read yet", d: ready(func(d *FullPullRequest) { d.ViewerPermission = "" }), unknown: true, reason: "Your access to the repository is not known yet: GitHub decides when asked"},
		{name: "access not read yet, but conflicting", d: ready(func(d *FullPullRequest) { d.ViewerPermission, d.PullRequest.Mergeable = "", MergeableConflicting }), blocker: BlockerConflicts, reason: "Resolve conflicts first"},
		{name: "GitHub still computing", d: ready(func(d *FullPullRequest) {
			d.PullRequest.Mergeable, d.PullRequest.MergeStateStatus = MergeableUnknown, "UNKNOWN"
		}), unknown: true, reason: "GitHub has not worked out yet whether it can be merged: it decides when asked"},
		{name: "neither read", d: ready(func(d *FullPullRequest) { d.PullRequest.Mergeable, d.PullRequest.MergeStateStatus = "", "" }), unknown: true, reason: "GitHub has not worked out yet whether it can be merged: it decides when asked"},
		{name: "merge state alone still computing", d: ready(func(d *FullPullRequest) { d.PullRequest.MergeStateStatus = "UNKNOWN" })},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got := tt.d.Mergeability()
			if got != (Mergeability{Blocker: tt.blocker, Unknown: tt.unknown, Reason: tt.reason}) {
				t.Errorf("got %+v, want blocker %q unknown %v reason %q", got, tt.blocker, tt.unknown, tt.reason)
			}
		})
	}
	d := ready(func(d *FullPullRequest) { d.MergeMethods = []MergeMethod{MergeSquash} })
	if got := mergeRefusal(&d, MergeRebase); got != "The repository does not allow merging with rebase" {
		t.Errorf("a method not allowed: %q", got)
	}
	if got := mergeRefusal(&d, MergeSquash); got != "" {
		t.Errorf("an allowed method: %q", got)
	}
}
