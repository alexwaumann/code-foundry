package gh

import (
	"cmp"
	"fmt"
	"slices"
	"strings"
)

// Whether the viewer can merge a pull request now, and if not why: worked out here and nowhere
// else, so that pr.get says it, pr.merge holds every caller to it, and the window, the plugins
// and the CLI show the same answer. The rules are those that the window's merge button had.
// GitHub has the last word: what it has not said yet (a merge state it is still computing, a
// permission not read yet) refuses nothing, and is said to be unknown.

// MergeBlocker is what keeps the viewer from merging a pull request now.
type MergeBlocker string

// The blockers, in the order they are told: the first that applies is the one.
const (
	BlockerClosed    MergeBlocker = "closed"
	BlockerMerged    MergeBlocker = "merged"
	BlockerDraft     MergeBlocker = "draft"
	BlockerAccess    MergeBlocker = "access"
	BlockerConflicts MergeBlocker = "conflicts"
	BlockerBehind    MergeBlocker = "behind"
	BlockerBlocked   MergeBlocker = "blocked"
)

// Mergeability is whether the viewer can merge a pull request now.
type Mergeability struct {
	// Blocker is what keeps them from it; "" when nothing does, as far as GitHub has said.
	Blocker MergeBlocker
	// Unknown: with no Blocker, GitHub has not said yet whether it conflicts or what its
	// rules ask, or the viewer's access is not read yet. A merge is tried: GitHub decides.
	Unknown bool
	// Reason is the blocker, or what is not known, for people to read; "" when it can merge.
	Reason string
}

// Mergeability is whether the viewer can merge d now.
func (d *FullPullRequest) Mergeability() Mergeability {
	pr := d.PullRequest
	no := func(b MergeBlocker, reason string) Mergeability { return Mergeability{Blocker: b, Reason: reason} }
	switch {
	case pr.State == PullRequestMerged:
		return no(BlockerMerged, "It is merged already")
	case pr.State != PullRequestOpen:
		return no(BlockerClosed, "Closed pull requests cannot be merged")
	case pr.Draft || pr.MergeStateStatus == "DRAFT":
		return no(BlockerDraft, "Draft pull requests cannot be merged")
	case d.ViewerPermission != "" && !d.ViewerCanUpdate():
		return no(BlockerAccess, "Merging needs write access")
	case conflicting(pr):
		return no(BlockerConflicts, "Resolve conflicts first")
	case pr.MergeStateStatus == "BEHIND":
		return no(BlockerBehind, fmt.Sprintf("Behind %s: this repository merges only up-to-date branches", cmp.Or(pr.BaseRef, "the base branch")))
	case pr.MergeStateStatus == "BLOCKED":
		return no(BlockerBlocked, blockedReason(pr))
	case d.ViewerPermission == "":
		return Mergeability{Unknown: true, Reason: "Your access to the repository is not known yet: GitHub decides when asked"}
	case computing(pr):
		return Mergeability{Unknown: true, Reason: "GitHub has not worked out yet whether it can be merged: it decides when asked"}
	}
	return Mergeability{}
}

// blockedReason says what keeps a blocked pull request from merging, as far as GitHub has
// told: its checks and its review decision. GitHub does not say which of its rules is unmet,
// and checks that run or fail may not be required, so it names what it knows without saying
// that is the cause.
func blockedReason(p PullRequest) string {
	var known []string
	switch p.Checks.State {
	case RollupPending, RollupExpected:
		known = append(known, "checks are still running")
	case RollupFailure, RollupError:
		known = append(known, "checks are failing")
	}
	switch p.ReviewDecision {
	case ReviewChangesRequested:
		known = append(known, "changes were requested")
	case ReviewRequired:
		known = append(known, "a review is required")
	}
	if len(known) == 0 {
		return "Blocked: required checks or reviews are missing"
	}
	s := strings.Join(known, " and ")
	return strings.ToUpper(s[:1]) + s[1:] + "; GitHub does not allow merging yet"
}

// adminMergeNote ends pr.merge's refusal of a blocked pull request.
const adminMergeNote = "an admin can still merge it on GitHub"

// computing reports that GitHub has computed neither whether p conflicts nor its merge state.
func computing(p PullRequest) bool {
	return (p.Mergeable == MergeableUnknown || p.Mergeable == "") && (p.MergeStateStatus == "UNKNOWN" || p.MergeStateStatus == "")
}

// mergeRefusal says why d cannot be merged with method, for people to read ("Resolve conflicts
// first"), or "". Blocked refuses an admin too, so that no agent merges past a repository's
// rules by accident (gh asks for --admin); the refusal says where an admin still can.
func mergeRefusal(d *FullPullRequest, method MergeMethod) string {
	if m := d.Mergeability(); m.Blocker == BlockerBlocked {
		return m.Reason + "; " + adminMergeNote
	} else if m.Blocker != "" {
		return m.Reason
	}
	if len(d.MergeMethods) > 0 && !slices.Contains(d.MergeMethods, method) {
		return fmt.Sprintf("The repository does not allow merging with %s", mergeMethodName(method))
	}
	return ""
}
