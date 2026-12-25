package gh

import (
	"slices"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/bus"
)

// What a pull request needs: its status, the most pressing thing it waits for, and what of it
// the user should do. Both are worked out here and nowhere else, and each record carries them
// (records.shown), so the lists, pr.get, the bell, the CLI, the window and the plugins read
// the same answer, and a revision covers them as it covers every field. A reader may pick from
// them, as the bell does, but works none of it out again. The rules are those that the window's
// Pull Requests page had.

// PullRequestStatus is what an open pull request waits for, the most pressing first; "" for one
// that is merged, closed or not read yet (Partial).
type PullRequestStatus string

// The statuses, in their order: the first five need the author.
const (
	StatusConflicts        PullRequestStatus = "conflicts"
	StatusChecksFailing    PullRequestStatus = "checks-failing"
	StatusChangesRequested PullRequestStatus = "changes-requested"
	StatusBehind           PullRequestStatus = "behind"
	StatusBlocked          PullRequestStatus = "blocked"
	StatusDraft            PullRequestStatus = "draft"
	StatusAwaitingReview   PullRequestStatus = "awaiting-review"
	StatusNoReviewers      PullRequestStatus = "no-reviewers"
	StatusChecksRunning    PullRequestStatus = "checks-running"
	StatusReady            PullRequestStatus = "ready"
	StatusOpen             PullRequestStatus = "open"
)

// NeedKind is something that a pull request needs of the user. Each but blocked is the
// kind of pr.task that hands it to a thread.
type NeedKind string

// The kinds: the user's review of somebody else's pull request, or what the author's own one
// needs of them.
const (
	NeedReview    NeedKind = "review"
	NeedConflicts NeedKind = "conflicts"
	NeedChecks    NeedKind = "checks"
	NeedChanges   NeedKind = "changes"
	NeedBehind    NeedKind = "behind"
	NeedBlocked   NeedKind = "blocked"
)

// ReviewReason is why a pull request needs the user's review.
type ReviewReason string

// The reasons: asked by name, asked through a team, asked before and changed since, or the
// user's review was dismissed.
const (
	ReasonRequested  ReviewReason = "requested"
	ReasonTeam       ReviewReason = "team"
	ReasonNewCommits ReviewReason = "new-commits"
	ReasonDismissed  ReviewReason = "dismissed"
)

// Need is one thing that a pull request needs of the user.
type Need struct {
	Kind NeedKind
	// Reason is a review's.
	Reason ReviewReason
	// PushedSince is of requested changes: the author pushed after every review that asked for
	// them. They are still requested, until the reviewer reviews again or the review is dismissed.
	PushedSince bool
}

// Shown is p with its Status and Needs of viewer, as a record shows it (records.shown); requested
// says that the search for the pull requests asking for the viewer's review found it. Outside
// the store it is for a fake one, whose pull requests are not records.
func Shown(p PullRequest, viewer string, requested bool) PullRequest {
	p.Status, p.Needs = statusOf(p), needsOf(p, viewer, requested)
	return p
}

// statusOf is what p waits for.
func statusOf(p PullRequest) PullRequestStatus {
	if p.State != PullRequestOpen || p.Partial {
		return ""
	}
	failing, running := checksFailing(p), checksRunning(p)
	switch {
	case conflicting(p):
		return StatusConflicts
	case failing:
		return StatusChecksFailing
	case changesRequested(p):
		return StatusChangesRequested
	case p.MergeStateStatus == "BEHIND":
		return StatusBehind
	case blockedAlone(p, running):
		return StatusBlocked
	case p.Draft:
		return StatusDraft
	}
	// GitHub's counts where it gave them: the lists have the first few.
	requests, reviews := countOf(p.ReviewRequestsTotal, len(p.ReviewRequests)), countOf(p.LatestReviewsTotal, len(p.LatestReviews))
	switch {
	case requests > 0 && p.ReviewDecision != ReviewApproved:
		return StatusAwaitingReview
	case requests == 0 && reviews == 0 && (p.ReviewDecision == ReviewRequired || p.ReviewDecision == ""):
		return StatusNoReviewers
	case running:
		return StatusChecksRunning
	case (p.ReviewDecision == ReviewApproved || p.ReviewDecision == "") && mergeableNow(p.MergeStateStatus):
		return StatusReady
	}
	return StatusOpen
}

// needsOf is what p needs of viewer, the most pressing first. requested says that GitHub's
// search for the pull requests that ask for the viewer's review found it, which is how a
// request of a team that the viewer is in is known.
func needsOf(p PullRequest, viewer string, requested bool) []Need {
	if p.State != PullRequestOpen {
		return nil
	}
	if viewer != "" && strings.EqualFold(p.Author, viewer) {
		return ownNeeds(p)
	}
	named := viewer != "" && slices.ContainsFunc(p.ReviewRequests, func(r string) bool { return strings.EqualFold(r, viewer) })
	if requested || named {
		// Through a team when the requests, all of them, name the viewer nowhere. Requests that
		// are not known (a row not read yet, the viewer's beyond the first few, no viewer yet)
		// are by name.
		reason := ReasonRequested
		if !named && viewer != "" && len(p.ReviewRequests) > 0 && countOf(p.ReviewRequestsTotal, 0) <= len(p.ReviewRequests) {
			reason = ReasonTeam
		}
		return []Need{{Kind: NeedReview, Reason: reason}}
	}
	// A review read without its commit says nothing of what changed since.
	if viewer == "" || p.Partial || !p.ReviewCommits {
		return nil
	}
	mine, ok := latestReviewOf(p, viewer)
	switch {
	case !ok:
		return nil
	case p.HeadSHA != "" && mine.CommitSHA != p.HeadSHA:
		// Also a review without a commit: GitHub has none when a force-push dropped it.
		return []Need{{Kind: NeedReview, Reason: ReasonNewCommits}}
	case strings.EqualFold(mine.State, "DISMISSED"):
		return []Need{{Kind: NeedReview, Reason: ReasonDismissed}}
	}
	return nil
}

// ownNeeds is what the author's own pull request needs of them: what keeps it from merging that
// is theirs to do. Blocked only when nothing else says why.
func ownNeeds(p PullRequest) []Need {
	if p.Partial {
		return nil
	}
	var out []Need
	if conflicting(p) {
		out = append(out, Need{Kind: NeedConflicts})
	}
	if checksFailing(p) {
		out = append(out, Need{Kind: NeedChecks})
	}
	if changesRequested(p) {
		out = append(out, Need{Kind: NeedChanges, PushedSince: pushedSinceChanges(p)})
	}
	if p.MergeStateStatus == "BEHIND" {
		out = append(out, Need{Kind: NeedBehind})
	}
	if len(out) == 0 && blockedAlone(p, checksRunning(p)) {
		out = append(out, Need{Kind: NeedBlocked})
	}
	return out
}

func conflicting(p PullRequest) bool {
	return p.Mergeable == MergeableConflicting || p.MergeStateStatus == "DIRTY"
}

func checksFailing(p PullRequest) bool {
	return p.Checks.Failed > 0 || p.Checks.State == RollupFailure || p.Checks.State == RollupError
}

func checksRunning(p PullRequest) bool {
	c := p.Checks
	return !checksFailing(p) && (c.Pending > 0 || c.State == RollupPending || c.State == RollupExpected)
}

// changesRequested reports whether a reviewer asks for changes: GitHub's decision says so, or a
// reviewer's latest review does, whatever the decision. An approval by someone else does not
// answer the reviewer who asked; where no review is required, GitHub decides nothing at all.
func changesRequested(p PullRequest) bool {
	return p.ReviewDecision == ReviewChangesRequested ||
		slices.ContainsFunc(p.LatestReviews, func(r Review) bool { return r.State == string(ReviewChangesRequested) })
}

// pushedSinceChanges reports whether the head moved after every latest review that asks for
// changes: false when none of them says on which commit it was.
func pushedSinceChanges(p PullRequest) bool {
	since := false
	for _, r := range p.LatestReviews {
		if r.State != string(ReviewChangesRequested) {
			continue
		}
		if !p.ReviewCommits || r.CommitSHA == "" || p.HeadSHA == "" || r.CommitSHA == p.HeadSHA {
			return false
		}
		since = true
	}
	return since
}

// blockedAlone reports whether GitHub says BLOCKED for what no other status explains: it says it
// for a draft, a missing required review and required checks still running too.
func blockedAlone(p PullRequest, running bool) bool {
	return p.MergeStateStatus == "BLOCKED" && !p.Draft && p.ReviewDecision != ReviewRequired && !running
}

// mergeableNow reports whether GitHub's merge state lets it merge now: CLEAN, UNSTABLE (a check
// that is not required fails) or HAS_HOOKS.
func mergeableNow(s MergeStateStatus) bool {
	return s == "CLEAN" || s == "UNSTABLE" || s == "HAS_HOOKS"
}

// countOf is GitHub's count where it gave one, else n.
func countOf(total *int, n int) int {
	if total != nil {
		return *total
	}
	return n
}

func latestReviewOf(p PullRequest, login string) (Review, bool) {
	for _, r := range p.LatestReviews {
		if strings.EqualFold(r.Author, login) {
			return r, true
		}
	}
	return Review{}, false
}

// view puts whom the needs are of, and the pull requests that the search for review requests
// lists, into the records, and returns the node ids of those that this changed: the revision
// covers the needs too, so each of them has a new one. requested is that search's list as it
// is shown; one that it leaves out is no longer asked for only when whole, the list being all
// that the search found.
func (rs *records) view(viewer string, requested []PullRequest, whole bool) (changed map[string]bool) {
	listed := make(map[string]bool, len(requested))
	for _, p := range requested {
		if p.ID != "" {
			listed[p.ID] = true
		}
	}
	rs.mu.Lock()
	defer rs.mu.Unlock()
	viewerWas := rs.viewer
	rs.viewer = viewer
	for id, r := range rs.byID {
		want := listed[id] || !whole && r.requested
		if want == r.requested && viewer == viewerWas {
			continue
		}
		was := r.shown(viewerWas)
		r.requested = want
		if _, moved := rs.changed(r, was); moved {
			if changed == nil {
				changed = map[string]bool{}
			}
			changed[id] = true
		}
	}
	return changed
}

// needsMoved are the events for those who show the pull requests whose needs changed
// (records.view) elsewhere than in the dashboard: their details and the branches that hold them,
// but for the branches of shown, whose events are on their way already.
func (s *Store) needsMoved(ids map[string]bool, shown map[branchKey]BranchPullRequests) []bus.Event {
	if len(ids) == 0 {
		return nil
	}
	events := s.detailsUpdated(ids, fullKey{})
	for _, e := range s.branchesUpdated(ids) {
		if u, ok := e.Value.(BranchPullRequestsUpdated); ok {
			if _, sent := shown[branchKey{u.Slug, u.HeadRef}]; sent {
				continue
			}
		}
		events = append(events, e)
	}
	return events
}
