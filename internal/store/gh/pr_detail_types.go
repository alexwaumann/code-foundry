package gh

import (
	"errors"
	"time"
)

// The pull request detail panel (GetPullRequestDetail), the reviewer picker
// (ListReviewerCandidates, SetReviewRequest), and revert.

// ErrFailedPrecondition means GitHub (or the store) refuses the operation in the pull
// request's current state: reverting one that is not merged (GraphQL UNPROCESSABLE),
// requesting a review from someone who cannot review (HTTP 422).
var ErrFailedPrecondition = errors.New("failed precondition")

// ErrMergeableNow, with ErrFailedPrecondition, is GitHub's refusal to turn on auto-merge for a
// pull request that it would merge right away (its "clean status"): auto-merge only waits for
// requirements that are not met. pr.merge's own auto merges it then (commands_pr_merge.go).
var ErrMergeableNow = errors.New("mergeable now")

// FullPullRequest is everything the detail panel shows about one pull request. Fetched
// on demand with one GraphQL request (pull_request_full.graphql) and cached per pull
// request.
type FullPullRequest struct {
	// PullRequest is the summary, as GetPullRequest returns it (ID is the node id). After a
	// push it has the commit before until that one's checks, commits and diff are here
	// (records.show).
	PullRequest PullRequest `json:"pullRequest"`
	// Now is the pull request as every list has it at the same moment: PullRequest, unless
	// that is still of the commit before a push. Never stored.
	Now  PullRequest `json:"-"`
	Body string      `json:"body,omitempty"`
	// Labels are the first 20; LabelsTruncated says there are more.
	Labels          []Label `json:"labels,omitempty"`
	LabelsTruncated bool    `json:"labelsTruncated,omitempty"`
	// Reviewers: one per login, requested first, then most recent review first.
	// ReviewersTruncated: more than 50 latest reviews or 50 pending requests exist.
	Reviewers          []Reviewer `json:"reviewers,omitempty"`
	ReviewersTruncated bool       `json:"reviewersTruncated,omitempty"`
	// Commits are the last 100, oldest first; CommitCount counts all of them.
	Commits     []Commit `json:"commits,omitempty"`
	CommitCount int      `json:"commitCount,omitempty"`
	// Comments are issue comments and submitted reviews (the last 100 of each), oldest
	// first. Inline review comments are in Threads, and so are the reviews that only
	// carried them (COMMENTED with an empty body): those are left out here.
	// CommentsTruncated covers both streams: either has more than 100.
	Comments          []Comment      `json:"comments,omitempty"`
	CommentsTruncated bool           `json:"commentsTruncated,omitempty"`
	Threads           []ReviewThread `json:"threads,omitempty"`
	ThreadsTruncated  bool           `json:"threadsTruncated,omitempty"`
	// Checks are every check on the head commit, failed first. ChecksTruncated: some
	// were not fetched (a page failed, which LastError reports, or MaxPages ran out).
	Checks          []CheckRun `json:"checks,omitempty"`
	ChecksTruncated bool       `json:"checksTruncated,omitempty"`
	MergeCommitSHA  string     `json:"mergeCommitSha,omitempty"`
	MergedBy        string     `json:"mergedBy,omitempty"`
	ClosedAt        time.Time  `json:"closedAt,omitzero"`
	// MergeMethods are the merge methods the repository allows, in GitHub's order
	// (merge commit, squash, rebase); empty if unknown (a row cached before they were
	// fetched).
	MergeMethods []MergeMethod `json:"mergeMethods,omitempty"`
	// AutoMerge: auto-merge is enabled on the pull request; AutoMergeMethod is the
	// method GitHub merges it with then ("" while it is off).
	AutoMerge       bool        `json:"autoMerge,omitempty"`
	AutoMergeMethod MergeMethod `json:"autoMergeMethod,omitempty"`
	// AutoMergeAllowed: the repository allows auto-merge ("Allow auto-merge"); false
	// when it does not, or for a row cached before it was fetched.
	AutoMergeAllowed bool `json:"autoMergeAllowed,omitempty"`
	// DefaultBranch is the repository's default branch; empty if unknown (a row cached
	// before it was fetched). A merge never deletes it.
	DefaultBranch string `json:"defaultBranch,omitempty"`
	// ViewerPermission is GitHub's RepositoryPermission (ADMIN, MAINTAIN, WRITE, TRIAGE,
	// READ); empty if unknown.
	ViewerPermission string `json:"viewerPermission,omitempty"`
	// ViewerCanClose and ViewerCanReopen are GitHub's viewerCanClose and viewerCanReopen:
	// the viewer may close it (the author, or triage access and up; GitHub reports it for
	// any state, merged included) or reopen it (false unless it is closed and not
	// merged). False for a row cached before they were fetched.
	ViewerCanClose  bool      `json:"viewerCanClose,omitempty"`
	ViewerCanReopen bool      `json:"viewerCanReopen,omitempty"`
	FetchedAt       time.Time `json:"fetchedAt"`
	// LastError is set when a refresh failed and this is the cached copy (FetchFailed),
	// or when a page of checks beyond the first failed (ChecksTruncated).
	LastError string `json:"-"`
	// FetchFailed: this is the cached copy, served because the fetch failed. Never
	// stored; it tells a stale copy from a fresh fetch whose LastError is about checks.
	FetchFailed bool `json:"-"`
	// Refreshing: this is the cached copy, not current, and a fetch is on its way;
	// PullRequestDetailUpdated says when it ended. Never stored.
	Refreshing bool `json:"-"`
}

// ViewerCanUpdate reports write access: the viewer may request reviewers and revert.
func (f *FullPullRequest) ViewerCanUpdate() bool {
	switch f.ViewerPermission {
	case "ADMIN", "MAINTAIN", "WRITE":
		return true
	}
	return false
}

// Label is a pull request label.
type Label struct {
	Name string `json:"name"`
	// Color is hex without "#".
	Color string `json:"color,omitempty"`
}

// Reviewer is one reviewer's latest review and whether a review is requested from them.
type Reviewer struct {
	// Login is a user login, or "org/team" for a team.
	Login     string `json:"login"`
	Team      bool   `json:"team,omitempty"`
	Bot       bool   `json:"bot,omitempty"`
	AvatarURL string `json:"avatarUrl,omitempty"`
	// State is the latest submitted review's state (APPROVED, CHANGES_REQUESTED,
	// COMMENTED, DISMISSED); empty when only requested.
	State       string    `json:"state,omitempty"`
	SubmittedAt time.Time `json:"submittedAt,omitzero"`
	// Requested: a review request is pending (after a review too: re-requested).
	Requested bool `json:"requested,omitempty"`
	// Stale: the latest review was of an older head commit.
	Stale bool `json:"stale,omitempty"`
}

// Commit is one commit of a pull request.
type Commit struct {
	SHA         string    `json:"sha"`
	Headline    string    `json:"headline"`
	AuthorLogin string    `json:"authorLogin,omitempty"`
	AuthorName  string    `json:"authorName,omitempty"`
	CommittedAt time.Time `json:"committedAt,omitzero"`
}

// CommentKind says what a Comment is.
type CommentKind string

// Comment kinds.
const (
	CommentIssue  CommentKind = "ISSUE_COMMENT"
	CommentReview CommentKind = "REVIEW"
	// CommentReviewComment is an inline comment in a review thread.
	CommentReviewComment CommentKind = "REVIEW_COMMENT"
)

// Comment is an issue comment, a submitted review, or an inline review comment.
type Comment struct {
	ID           string      `json:"id"`
	Kind         CommentKind `json:"kind"`
	Author       string      `json:"author,omitempty"`
	AuthorBot    bool        `json:"authorBot,omitempty"`
	AuthorAvatar string      `json:"authorAvatar,omitempty"`
	Body         string      `json:"body,omitempty"`
	CreatedAt    time.Time   `json:"createdAt,omitzero"`
	URL          string      `json:"url,omitempty"`
	// Path is the file of an inline review comment.
	Path string `json:"path,omitempty"`
	// ReviewState is a review's state (APPROVED, CHANGES_REQUESTED, COMMENTED,
	// DISMISSED).
	ReviewState string `json:"reviewState,omitempty"`
	// ReviewID is the node id of the review an inline review comment belongs to, so
	// a client can group a review's inline comments; empty for other kinds.
	ReviewID string `json:"reviewId,omitempty"`
}

// ReviewThread is an inline review conversation on one diff line.
type ReviewThread struct {
	ID   string `json:"id"`
	Path string `json:"path"`
	// Line is the line in the current diff or, when outdated, the original line.
	Line int `json:"line,omitempty"`
	// Side is GitHub's DiffSide: LEFT (base) or RIGHT (head).
	Side     string `json:"side,omitempty"`
	Resolved bool   `json:"resolved,omitempty"`
	Outdated bool   `json:"outdated,omitempty"`
	// Comments are the first 20, oldest first.
	Comments          []Comment `json:"comments"`
	CommentsTruncated bool      `json:"commentsTruncated,omitempty"`
}

// ReviewerKind is a review request's target type.
type ReviewerKind string

// Reviewer kinds.
const (
	ReviewerUser ReviewerKind = "USER"
	ReviewerTeam ReviewerKind = "TEAM"
)

// ReviewerCandidate is someone the reviewer picker offers.
type ReviewerCandidate struct {
	// ID is GitHub's node id.
	ID   string       `json:"id"`
	Kind ReviewerKind `json:"kind"`
	// Login is a user login, or "org/team" for a team.
	Login     string `json:"login"`
	Name      string `json:"name,omitempty"`
	AvatarURL string `json:"avatarUrl,omitempty"`
	Requested bool   `json:"requested,omitempty"`
}

// ReviewerCandidates is the picker's list: the pending requests first, then the search
// results, each by login, without the pull request's author or duplicates.
type ReviewerCandidates struct {
	Candidates []ReviewerCandidate
	// More: more people match the search than GitHub or the store gave.
	More bool
}

// ReviewRequest asks for (or withdraws) a review.
type ReviewRequest struct {
	// Login is a user login, or a team as "org/team" or its slug.
	Login     string
	Kind      ReviewerKind
	Requested bool
}

// RevertResult is the pull request RevertPullRequest opened.
type RevertResult struct {
	Number int
	URL    string
}

// MergeMethod is GitHub's PullRequestMergeMethod.
type MergeMethod string

// Merge methods.
const (
	MergeCommit MergeMethod = "MERGE"
	MergeSquash MergeMethod = "SQUASH"
	MergeRebase MergeMethod = "REBASE"
)

// MergeRequest is how MergePullRequest merges.
type MergeRequest struct {
	Method MergeMethod
	// DeleteBranch deletes the head branch on GitHub after a successful merge, unless it
	// lives in a fork or is the repository's default branch or the base branch.
	DeleteBranch bool
	// ExpectedHeadSHA is the head commit the client showed (optional). When set, the
	// merge is refused unless GitHub's head is still this commit, and it is the
	// mutation's expectedHeadOid.
	ExpectedHeadSHA string
}

// MergeResult is what MergePullRequest did.
type MergeResult struct {
	// Merged: GitHub reports the pull request merged.
	Merged bool
	// SHA is the merge commit (squash and rebase: the last commit on the base branch).
	SHA string
	// BranchDeleted: the head branch was deleted, or GitHub had already deleted it.
	BranchDeleted bool
	// Message says what happened, for people: the merge, then the branch deletion or
	// why the branch was kept.
	Message string
}

// PullRequestDetailUpdated is published when a cached FullPullRequest changed or went
// stale (a poll saw the pull request change, a review request was set, it was
// reverted or merged), or when a fetch ended that a read was promised or that somebody asked
// for. Clients re-read with GetPullRequestDetail.
type PullRequestDetailUpdated struct {
	Slug   string
	Number int
	// Unchanged: the pull request's data is as it was; only what a client reads about
	// the copy moved (fetched_at, refreshing, fetch_failed).
	Unchanged bool
}
