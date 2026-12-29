// Package gh is the GitHub store: the authenticated viewer, the viewer's pull requests
// (authored, review requested, reviewed, recently merged), the default-branch CI of
// tracked repositories, the viewer's pull requests on watched branches, monthly stats,
// and on-demand pull request and ref check details.
//
// All GitHub access goes through a Runner: HTTPRunner calls api.github.com (GraphQL and
// REST) over one keep-alive HTTP client with the token `gh auth token` prints, so the
// user's gh login is the only credential. A single worker goroutine owns the network: one
// request in flight at a time, at least MinGap between requests, exponential backoff with
// jitter on errors, and a global pause when GitHub's rate limit runs low.
//
// Polling is viewer-scoped and change-driven (poll.go): every PollInterval one GraphQL
// request fetches a cheap fingerprint of everything (the viewer's PR lists, each PR's
// updatedAt, head and check counts, each tracked default branch's head and check counts,
// watched branches, and the monthly stats when due). Details are fetched only for pull
// requests whose fingerprint changed, and failing-check lists only for default branches
// whose failure count or head changed.
//
// Results are cached in SQLite (Migrate creates the gh_* tables), so reads are served
// from the last-known state immediately on daemon start. Readers get an immutable
// Snapshot; changes are announced on the bus only when the data changed (ViewerUpdated,
// DashboardUpdated, RepoActivityUpdated, BranchPullRequestsUpdated), plus a small Polled
// event after every poll for freshness displays.
package gh

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"time"
)

// Service is the GitHub store as seen by API handlers. *Store implements it; ghtest
// provides a fake.
type Service interface {
	// Snapshot returns the current immutable state. Never nil.
	Snapshot() *Snapshot
	// Track adds a repository ("owner/name") to the poll: its default branch CI is
	// watched and the dashboards count its pull requests as tracked.
	Track(slug string) error
	// Untrack removes a repository from the poll. Its cache is kept.
	Untrack(slug string) error
	// Refresh polls now. With a slug it waits for that poll to finish and returns its
	// error; an empty slug only marks the poll due and returns immediately.
	Refresh(ctx context.Context, slug string) error
	// PullRequest returns one pull request with its head commit's checks.
	PullRequest(ctx context.Context, slug string, number int) (PullRequestDetail, error)
	// KnownPullRequest is a pull request as the store knows it now, from whatever read it:
	// never asks GitHub and watches nothing; false when nothing is known of it. Cheap, for
	// a palette row's title.
	KnownPullRequest(slug string, number int) (PullRequest, bool)
	// PullRequestSummary returns the fields of one pull request that every list has too, as
	// the lists show them, and keeps it in the poll for a while (pr_follow.go):
	// PullRequestUpdated says when they change. It waits for GitHub only when nothing is
	// known of the pull request.
	PullRequestSummary(ctx context.Context, slug string, number int) (PullRequest, error)
	// PullRequestChecks is PullRequest for who reads again at each PullRequestUpdated: it
	// keeps the pull request in the poll as PullRequestSummary does, and asks GitHub only for
	// the check runs, when their counts or the head commit moved.
	PullRequestChecks(ctx context.Context, slug string, number int) (PullRequestDetail, error)
	// BranchPullRequests returns the viewer's cached pull requests whose head is
	// branch head of the repository, and keeps that branch in the poll for a while
	// (activity.go). It never waits on GitHub.
	BranchPullRequests(ctx context.Context, slug, head string) (BranchPullRequests, error)
	// BranchesPullRequests is the batched form of BranchPullRequests: it validates and
	// deduplicates queries, keeps every requested branch in the poll, triggers at most
	// one poll wakeup for newly watched branches, and returns results in input order.
	BranchesPullRequests(ctx context.Context, queries []BranchQuery) ([]BranchPullRequests, error)
	// WatchProjects extends the project-wide lists' poll lease (poll_projects.go) and,
	// when the cached lists are missing or stale, queues a coalesced background refresh
	// without blocking.
	WatchProjects()
	// FullPullRequest returns everything the detail panel shows about one pull request.
	// Any cached copy answers at once, Refreshing with a fetch behind it when it is not
	// current; only nothing cached, refresh, and the read after this store's own write
	// wait for GitHub (pr_detail.go). On fetch failure the cached copy comes back with
	// LastError set.
	FullPullRequest(ctx context.Context, slug string, number int, refresh bool) (FullPullRequest, error)
	// ReviewerCandidates returns who can be asked to review a pull request: the pending
	// requests and, for a non-empty query, the assignable users GitHub matches (up to 20;
	// a query of several words keeps the users matching every word, best first).
	ReviewerCandidates(ctx context.Context, slug string, number int, query string) (ReviewerCandidates, error)
	// SetReviewRequest requests or withdraws a review and returns the pending requests
	// afterwards (logins and "org/team"); ErrFailedPrecondition when GitHub answered
	// but did not add (or withdraw) the reviewer.
	SetReviewRequest(ctx context.Context, slug string, number int, r ReviewRequest) ([]string, error)
	// RevertPullRequest opens a pull request reverting a merged one
	// (ErrFailedPrecondition when it is not merged).
	RevertPullRequest(ctx context.Context, slug string, number int) (RevertResult, error)
	// MergePullRequest merges an open pull request, guarded by the cached head commit
	// (ErrFailedPrecondition when it is not open, a draft, its head moved, or GitHub
	// refuses), and optionally deletes its head branch.
	MergePullRequest(ctx context.Context, slug string, number int, r MergeRequest) (MergeResult, error)
	// SubmitPullRequestReview submits a review as the viewer (ErrInvalidArgument for a
	// bad event, body or expected head; ErrFailedPrecondition when the pull request has
	// another head than the expected one, or, with GitHub's message, when GitHub refuses)
	// (pr_review.go).
	SubmitPullRequestReview(ctx context.Context, slug string, number int, r ReviewSubmission) (SubmittedReview, error)
	// AddPullRequestComment posts a comment on a pull request's conversation as the
	// viewer. Errors as for SubmitPullRequestReview.
	AddPullRequestComment(ctx context.Context, slug string, number int, body string) (PostedComment, error)
	// SetPullRequestCheckbox ticks or unticks one task-list item of a pull request's
	// description, re-reading it from GitHub so a concurrent edit is kept (pr_checkbox.go).
	// ErrFailedPrecondition when the item is gone or no longer reads as shown, or GitHub
	// refuses; ErrPermissionDenied when the viewer may not edit it. On any answer from
	// GitHub the detail is invalidated.
	SetPullRequestCheckbox(ctx context.Context, slug string, number int, r CheckboxChange) (CheckboxResult, error)
	// SetPullRequestDraft marks an open draft ready for review (draft false) or converts
	// an open pull request to a draft (ErrFailedPrecondition when it is not open or
	// already so; GitHub's refusals relayed) (pr_draft.go).
	SetPullRequestDraft(ctx context.Context, slug string, number int, draft bool) (DraftResult, error)
	// SetPullRequestAutoMerge enables GitHub's auto-merge with a method, guarded by the
	// head like MergePullRequest, or disables it (ErrFailedPrecondition when the pull
	// request is not open, auto-merge is already so, the repository disallows it or the
	// method, or GitHub refuses) (pr_draft.go).
	SetPullRequestAutoMerge(ctx context.Context, slug string, number int, r AutoMergeChange) (AutoMergeResult, error)
	// SetPullRequestClosed closes an open pull request (closed true) or reopens a closed,
	// unmerged one (ErrFailedPrecondition when it is not in the state that allows it,
	// ErrPermissionDenied when GitHub says the viewer may not; GitHub's refusals
	// relayed) (pr_close.go).
	SetPullRequestClosed(ctx context.Context, slug string, number int, closed bool) (ClosedResult, error)
	// PullRequestDiff returns a pull request's unified diff, at most PullRequestDiffMax,
	// cached per pull request and head commit (pr_files.go).
	PullRequestDiff(ctx context.Context, slug string, number int, refresh bool) (PullRequestDiff, error)
	// PullRequestFile returns one file at a full commit SHA, at most
	// PullRequestFileMax; a missing path is NotFound, not an error (pr_files.go).
	PullRequestFile(ctx context.Context, slug, ref, path string) (PullRequestFile, error)
}

// Errors returned by the store and the runner. Match with errors.Is.
var (
	// ErrNotAuthenticated means gh has no valid credentials (`gh auth login` needed).
	ErrNotAuthenticated = errors.New("gh is not authenticated (run `gh auth login`)")
	// ErrRateLimited means GitHub's primary or secondary rate limit was hit, or the
	// store is pausing because the remaining budget is low.
	ErrRateLimited = errors.New("github rate limit")
	// ErrNotFound means the repository, pull request, or ref does not exist (or is not
	// visible to the viewer).
	ErrNotFound = errors.New("not found on github")
	// ErrNetwork means gh could not reach GitHub.
	ErrNetwork = errors.New("cannot reach github")
	// ErrServerTimeout means GitHub gave up on the query (HTTP 502/504), which happens
	// when a GraphQL query needs more than ~10s of server time.
	ErrServerTimeout = errors.New("github timed out computing the query")
	// ErrInvalidSlug means a repository slug is not "owner/name".
	ErrInvalidSlug = errors.New(`invalid repository slug (want "owner/name")`)
	// ErrInvalidArgument covers other malformed arguments (PR number, ref).
	ErrInvalidArgument = errors.New("invalid argument")
	// ErrPermissionDenied means GitHub refused the request for lack of access: GraphQL
	// FORBIDDEN, or an HTTP 403 that is not a rate limit (missing scope, SSO, no write
	// access to the repository).
	ErrPermissionDenied = errors.New("permission denied on github")
)

// slugRE matches GitHub owner/name pairs. Owners are alphanumerics and hyphens;
// repository names also allow '.' and '_'.
var slugRE = regexp.MustCompile(`^[a-z0-9](?:[a-z0-9-]{0,38})/[a-z0-9._-]{1,100}$`)

// NormalizeSlug lower-cases and validates "owner/name". GitHub slugs are
// case-insensitive, so the lower-cased form is the cache and snapshot key.
func NormalizeSlug(slug string) (string, error) {
	s := strings.ToLower(strings.TrimSpace(slug))
	if !slugRE.MatchString(s) || strings.HasSuffix(s, "/.") || strings.HasSuffix(s, "/..") {
		return "", fmt.Errorf("%w: %q", ErrInvalidSlug, slug)
	}
	return s, nil
}

func splitSlug(slug string) (owner, name string) {
	owner, name, _ = strings.Cut(slug, "/")
	return owner, name
}

// ReviewDecision is GitHub's PullRequestReviewDecision; empty when none applies.
type ReviewDecision string

// Review decisions.
const (
	ReviewApproved         ReviewDecision = "APPROVED"
	ReviewChangesRequested ReviewDecision = "CHANGES_REQUESTED"
	ReviewRequired         ReviewDecision = "REVIEW_REQUIRED"
)

// Mergeable is GitHub's MergeableState.
type Mergeable string

// Mergeable states.
const (
	MergeableMergeable   Mergeable = "MERGEABLE"
	MergeableConflicting Mergeable = "CONFLICTING"
	MergeableUnknown     Mergeable = "UNKNOWN"
)

// MergeStateStatus is GitHub's MergeStateStatus (BEHIND, BLOCKED, CLEAN, DIRTY,
// HAS_HOOKS, UNKNOWN, UNSTABLE, DRAFT). Kept as GitHub's string.
type MergeStateStatus string

// RollupState is GitHub's StatusState for a commit's check rollup; empty when the
// commit has no checks.
type RollupState string

// Rollup states.
const (
	RollupPending  RollupState = "PENDING"
	RollupSuccess  RollupState = "SUCCESS"
	RollupFailure  RollupState = "FAILURE"
	RollupError    RollupState = "ERROR"
	RollupExpected RollupState = "EXPECTED"
)

// CheckStatus is GitHub's CheckStatusState (QUEUED, IN_PROGRESS, COMPLETED, WAITING,
// PENDING, REQUESTED).
type CheckStatus string

// Check statuses used by the mapping code.
const (
	StatusQueued     CheckStatus = "QUEUED"
	StatusInProgress CheckStatus = "IN_PROGRESS"
	StatusCompleted  CheckStatus = "COMPLETED"
	StatusPending    CheckStatus = "PENDING"
)

// CheckConclusion is GitHub's CheckConclusionState; empty until completed.
type CheckConclusion string

// Check conclusions used by the mapping code.
const (
	ConclusionSuccess CheckConclusion = "SUCCESS"
	ConclusionFailure CheckConclusion = "FAILURE"
)

// Viewer is the authenticated GitHub user.
type Viewer struct {
	// ID is the GraphQL node id (filters commit history by author). Empty in caches
	// written before Phase 3a; the next viewer poll fills it.
	ID        string `json:"id,omitempty"`
	Login     string `json:"login"`
	Name      string `json:"name,omitempty"`
	AvatarURL string `json:"avatarUrl,omitempty"`
	URL       string `json:"url,omitempty"`
}

// CheckRollup buckets a commit's checks for display.
type CheckRollup struct {
	State   RollupState `json:"state,omitempty"`
	Total   int         `json:"total"`
	Passed  int         `json:"passed"`
	Failed  int         `json:"failed"`
	Pending int         `json:"pending"`
	Skipped int         `json:"skipped"`
}

// PullRequest is one pull request in the viewer's scope with its head commit's check
// rollup. Polled pull requests carry every field; PullRequest fills the same set.
type PullRequest struct {
	// ID is GitHub's node id (the poll's key).
	ID      string `json:"id,omitempty"`
	Number  int    `json:"number"`
	Title   string `json:"title"`
	Author  string `json:"author,omitempty"`
	HeadRef string `json:"headRef"`
	HeadSHA string `json:"headSha"`
	BaseRef string `json:"baseRef"`
	// BaseSHA is the base branch's head commit when GitHub last computed the pull
	// request; empty in a cache written before it was fetched.
	BaseSHA           string           `json:"baseSha,omitempty"`
	Draft             bool             `json:"draft,omitempty"`
	ReviewDecision    ReviewDecision   `json:"reviewDecision,omitempty"`
	Mergeable         Mergeable        `json:"mergeable,omitempty"`
	MergeStateStatus  MergeStateStatus `json:"mergeStateStatus,omitempty"`
	IsCrossRepository bool             `json:"isCrossRepository,omitempty"`
	HeadRepoSlug      string           `json:"headRepoSlug,omitempty"`
	URL               string           `json:"url"`
	UpdatedAt         time.Time        `json:"updatedAt"`
	Checks            CheckRollup      `json:"checks"`
	// Repo is the "owner/name" (lower case) of the pull request's repository.
	Repo      string           `json:"repo,omitempty"`
	State     PullRequestState `json:"state,omitempty"`
	CreatedAt time.Time        `json:"createdAt,omitzero"`
	MergedAt  time.Time        `json:"mergedAt,omitzero"`
	// Size of the change.
	Additions    int `json:"additions,omitempty"`
	Deletions    int `json:"deletions,omitempty"`
	ChangedFiles int `json:"changedFiles,omitempty"`
	// Comments counts issue and review comments; Reviews counts submitted reviews.
	// Open pull requests only (closed and merged ones are fetched with the summary).
	Comments int `json:"comments,omitempty"`
	Reviews  int `json:"reviews,omitempty"`
	// LatestReviews is each reviewer's latest review: the first detailNodes of them.
	LatestReviews []Review `json:"latestReviews,omitempty"`
	// LatestReviewsTotal and ReviewRequestsTotal are how many of each GitHub has. Nil where
	// they were not fetched: a closed pull request, and a cache written before they were.
	LatestReviewsTotal  *int `json:"latestReviewsTotal,omitempty"`
	ReviewRequestsTotal *int `json:"reviewRequestsTotal,omitempty"`
	// ReviewCommits: LatestReviews were fetched with each review's commit. False in a
	// cache written before they were, so the poll refetches such an open pull request
	// once (records.needsRead).
	ReviewCommits bool `json:"reviewCommits,omitempty"`
	// ReviewRequests are the pending review requests: user logins and "org/team" slugs.
	ReviewRequests []string `json:"reviewRequests,omitempty"`
	// Partial is set while only the poll's fingerprint is known (the detail fetch is
	// pending or failed): Title and the detail fields are empty.
	Partial bool `json:"partial,omitempty"`
	// Status and Needs are what the pull request waits for and what of it the viewer should do
	// (pr_needs.go). Its record works them out (records.shown), from the fields above, the viewer
	// and the search for review requests, so they are not in SQLite: a row that no record has
	// filled has none.
	Status PullRequestStatus `json:"-"`
	Needs  []Need            `json:"-"`
	// Revision orders what the store said about this pull request: it grows with every change
	// of the fields above (records.changed), and the same one has the same fields. Not in
	// SQLite; zero in a row that no record has filled, and in a detail that keeps an older head
	// than its record has (keepCommit).
	Revision int64 `json:"-"`
}

// Review is one reviewer's latest review.
type Review struct {
	Author      string    `json:"author,omitempty"`
	State       string    `json:"state"` // APPROVED, CHANGES_REQUESTED, COMMENTED, DISMISSED, PENDING
	SubmittedAt time.Time `json:"submittedAt,omitzero"`
	// CommitSHA is the head commit the review was submitted on. Empty in a cache written
	// before it was fetched (or when GitHub has no commit for it).
	CommitSHA string `json:"commitSha,omitempty"`
}

// CheckRun is one check on a commit: a check run (GitHub Actions job, app check) or a
// legacy commit status context mapped onto the same shape.
type CheckRun struct {
	// ID is which check of its commit it is, the same in every read: a check run's GitHub
	// node id, a commit status's context (a commit has one status of each).
	ID string `json:"id,omitempty"`
	// CheckRunID is GitHub's number of a check run (of GitHub Actions, the job's), and
	// WorkflowRunID that of the run of GitHub Actions it is part of. 0 for a commit status.
	CheckRunID    int64           `json:"checkRunId,omitempty"`
	WorkflowRunID int64           `json:"workflowRunId,omitempty"`
	Name          string          `json:"name"`
	Workflow      string          `json:"workflow,omitempty"`
	Status        CheckStatus     `json:"status"`
	Conclusion    CheckConclusion `json:"conclusion,omitempty"`
	URL           string          `json:"url,omitempty"`
	Description   string          `json:"description,omitempty"`
	StartedAt     time.Time       `json:"startedAt,omitzero"`
	CompletedAt   time.Time       `json:"completedAt,omitzero"`
	// App is the slug of the GitHub App that made a check run ("github-actions");
	// empty for a commit status, and in caches written before it was fetched.
	App string `json:"app,omitempty"`
}

// ViewerState is the viewer plus fetch status.
type ViewerState struct {
	// Viewer is nil until the first successful fetch or cache load.
	Viewer *Viewer
	// Authenticated is false once there was no token or GitHub rejected it, and true
	// again after a successful request or auth check (Runner.AuthStatus).
	Authenticated bool
	FetchedAt     time.Time
	LastError     string
}

// RepoState is one repository's activity: the viewer's monthly stats there and its
// default branch CI, each with its own fetch time and error.
type RepoState struct {
	Slug    string
	Tracked bool
	// CanonicalSlug is the repository's current name on GitHub when it differs from
	// Slug (renamed or transferred; the remote URL still redirects), "" otherwise. Search
	// results carry it, so readers map it back to Slug (Snapshot.LocalRepo).
	CanonicalSlug string
	Activity      RepoActivity
}

// PollState is the outcome of the last poll.
type PollState struct {
	// FetchedAt is when the last successful poll finished.
	FetchedAt time.Time
	// LastError is the last poll's error; empty after a success.
	LastError string
}

// PullRequestDetail is one pull request with the checks on its head commit.
type PullRequestDetail struct {
	PullRequest PullRequest `json:"pullRequest"`
	Checks      []CheckRun  `json:"checks"`
	// ChecksTruncated: the commit has more checks than Checks (MaxPages ran out).
	// PullRequest.Checks counts them all.
	ChecksTruncated bool      `json:"checksTruncated,omitempty"`
	FetchedAt       time.Time `json:"fetchedAt"`
	// LastError is set when a refresh failed and this is the stale cached copy.
	LastError string `json:"-"`
}

// Snapshot is the store's immutable published state. Never mutate it.
type Snapshot struct {
	Viewer ViewerState
	// Repos holds tracked repositories and any cached untracked ones, keyed by
	// normalized slug.
	Repos map[string]RepoState
	// Dashboard is the viewer's pull request dashboards and global monthly stats
	// (activity.go), unfiltered: readers keep the tracked repositories they want. The pull
	// requests in its lists and those of Projects are their records' (pr_record.go).
	Dashboard Dashboard
	// Projects are the project-wide lists of the Pull Requests page (poll_projects.go),
	// apart from Dashboard so that none of its readers sees them.
	Projects ProjectPullRequests
	Poll     PollState
}

// Repo returns the state for slug (any case). ok is false for an unknown or invalid slug.
func (s *Snapshot) Repo(slug string) (RepoState, bool) {
	key, err := NormalizeSlug(slug)
	if err != nil {
		return RepoState{}, false
	}
	r, ok := s.Repos[key]
	return r, ok
}

// LocalRepo maps a pull request's repository (the name GitHub reports now) to the slug
// the store knows it by: a repository whose CanonicalSlug it is, else repo itself.
func (s *Snapshot) LocalRepo(repo string) string {
	key, err := NormalizeSlug(repo)
	if err != nil {
		return repo
	}
	if _, ok := s.Repos[key]; ok {
		return repo
	}
	for slug, r := range s.Repos {
		if r.CanonicalSlug == key {
			return slug
		}
	}
	return repo
}

func (s *Snapshot) clone() *Snapshot {
	n := &Snapshot{Viewer: s.Viewer, Dashboard: s.Dashboard, Projects: s.Projects, Poll: s.Poll, Repos: make(map[string]RepoState, len(s.Repos)+1)}
	for k, v := range s.Repos {
		n.Repos[k] = v
	}
	return n
}

// Polled is published after every poll, successful or not. It is how clients keep an
// "updated Ns ago" display current without re-reading anything: the data events are
// published only when data changed.
type Polled struct {
	// FetchedAt is when the last successful poll finished (it may be older than this
	// poll when this one failed).
	FetchedAt time.Time
	LastError string
	// ProjectsFetchedAt and ProjectsLastError are Snapshot.Projects' (fetched in the
	// same cycle, before this event).
	ProjectsFetchedAt time.Time
	ProjectsLastError string
}

// ViewerUpdated is published on the bus when the viewer or authentication state changes.
type ViewerUpdated struct {
	FetchedAt time.Time
}
