package pageapi

import "time"

// These are the results of the pull request reads. Their names, fields and spelling are
// what plugins are written against: a field can be added, and then every plugin gets it, but
// one that is renamed or removed breaks them. The host's own messages have more and may
// change; a field that is not here must not reach a page.

type GetViewerResponse struct {
	Viewer        *GhViewer `json:"viewer,omitempty"`
	Authenticated bool      `json:"authenticated"`
	FetchedAt     time.Time `json:"fetchedAt,omitzero"`
	LastError     string    `json:"lastError"`
}

type GhViewer struct {
	Login     string `json:"login"`
	Name      string `json:"name"`
	AvatarURL string `json:"avatarUrl"`
	URL       string `json:"url"`
}

type GetDashboardResponse struct {
	Viewer             *GhViewer            `json:"viewer,omitempty"`
	Authenticated      bool                 `json:"authenticated"`
	Authored           []PullRequest        `json:"authored"`
	ReviewRequested    []PullRequest        `json:"reviewRequested"`
	RecentlyMerged     []PullRequest        `json:"recentlyMerged"`
	Stats              *ActivityStats       `json:"stats,omitempty"`
	FetchedAt          time.Time            `json:"fetchedAt,omitzero"`
	LastError          string               `json:"lastError"`
	TrackedSlugs       []string             `json:"trackedSlugs"`
	Reviewed           []PullRequest        `json:"reviewed"`
	DashboardsDisabled bool                 `json:"dashboardsDisabled"`
	ProjectOpen        *ProjectPullRequests `json:"projectOpen,omitempty"`
	ProjectMerged      *ProjectPullRequests `json:"projectMerged,omitempty"`
	ProjectsFetchedAt  time.Time            `json:"projectsFetchedAt,omitzero"`
	ProjectsLastError  string               `json:"projectsLastError"`
	// How many GitHub has for each list, which holds at most 50 of them.
	AuthoredTotal        int32 `json:"authoredTotal"`
	ReviewRequestedTotal int32 `json:"reviewRequestedTotal"`
	ReviewedTotal        int32 `json:"reviewedTotal"`
	RecentlyMergedTotal  int32 `json:"recentlyMergedTotal"`
}

type PullRequest struct {
	RepoSlug          string              `json:"repoSlug"`
	Number            int32               `json:"number"`
	Title             string              `json:"title"`
	Author            string              `json:"author"`
	HeadRef           string              `json:"headRef"`
	HeadSHA           string              `json:"headSha" doc:"The head now. Where pr.detail's checks or commits are shown too, a merge and a review take its commit.headSha."`
	BaseRef           string              `json:"baseRef"`
	Draft             bool                `json:"draft"`
	ReviewDecision    ReviewDecision      `json:"reviewDecision,omitempty"`
	Mergeable         Mergeable           `json:"mergeable,omitempty"`
	MergeStateStatus  MergeStateStatus    `json:"mergeStateStatus,omitempty"`
	IsCrossRepository bool                `json:"isCrossRepository"`
	HeadRepoSlug      string              `json:"headRepoSlug"`
	URL               string              `json:"url"`
	UpdatedAt         time.Time           `json:"updatedAt,omitzero"`
	Checks            *CheckRollup        `json:"checks,omitempty"`
	State             PullRequestState    `json:"state"`
	CreatedAt         time.Time           `json:"createdAt,omitzero"`
	MergedAt          time.Time           `json:"mergedAt,omitzero"`
	Additions         int32               `json:"additions"`
	Deletions         int32               `json:"deletions"`
	ChangedFiles      int32               `json:"changedFiles"`
	CommentCount      int32               `json:"commentCount"`
	ReviewCount       int32               `json:"reviewCount"`
	LatestReviews     []PullRequestReview `json:"latestReviews"`
	ReviewRequests    []string            `json:"reviewRequests"`
	Partial           bool                `json:"partial"`
	BaseSHA           string              `json:"baseSha"`
	// NodeID is GitHub's: the same pull request also when its repository has another name.
	NodeID string `json:"nodeId"`
	// Revision is a whole number that grows when a field above changes. Of two answers about
	// one pull request, from any operations, the one with the higher revision is the newer.
	Revision float64 `json:"revision"`
}

type ReviewDecision string

func (ReviewDecision) Values() []string {
	return []string{"approved", "changes-requested", "review-required"}
}

type Mergeable string

func (Mergeable) Values() []string {
	return []string{"mergeable", "conflicting", "unknown"}
}

type MergeStateStatus string

func (MergeStateStatus) Values() []string {
	return []string{"behind", "blocked", "clean", "dirty", "has-hooks", "unknown", "unstable", "draft"}
}

type CheckRollup struct {
	State   CheckRollupState `json:"state,omitempty" doc:"Left out when there are no checks."`
	Total   int32            `json:"total"`
	Passed  int32            `json:"passed"`
	Failed  int32            `json:"failed"`
	Pending int32            `json:"pending"`
	Skipped int32            `json:"skipped"`
}

type CheckRollupState string

func (CheckRollupState) Values() []string {
	return []string{"pending", "success", "failure", "error", "expected"}
}

type PullRequestState string

func (PullRequestState) Values() []string {
	return []string{"open", "closed", "merged"}
}

type PullRequestReview struct {
	Author      string                 `json:"author"`
	State       PullRequestReviewState `json:"state,omitempty" doc:"Left out when it is one that this version of the app does not know."`
	SubmittedAt time.Time              `json:"submittedAt,omitzero"`
	CommitSHA   string                 `json:"commitSha"`
}

type PullRequestReviewState string

func (PullRequestReviewState) Values() []string {
	return []string{"pending", "commented", "approved", "changes-requested", "dismissed"}
}

type ActivityStats struct {
	Months        []MonthActivity `json:"months"`
	CommitsSource CommitsSource   `json:"commitsSource,omitempty" doc:"What commits counts: those that a search finds, or where that gives none the contributions of the user's profile."`
	FetchedAt     time.Time       `json:"fetchedAt,omitzero"`
	LastError     string          `json:"lastError"`
}

// CommitsSource is where GitHub's numbers of commits are from.
type CommitsSource string

func (CommitsSource) Values() []string { return []string{"search", "contributions"} }

type MonthActivity struct {
	Month   string `json:"month"`
	Commits int32  `json:"commits"`
	Merged  int32  `json:"merged"`
}

type ProjectPullRequests struct {
	PullRequests []PullRequest `json:"pullRequests"`
	TotalCount   int32         `json:"totalCount"`
	SearchURL    string        `json:"searchUrl"`
}

type GetPullRequestDetailResponse struct {
	Detail *PullRequestDetail `json:"detail,omitempty"`
}

// PullRequestDetail is everything about a pull request: the pull request as it is now
// (summary), what was read of one commit of it (commit), and what belongs to neither.
type PullRequestDetail struct {
	Summary                PullRequest               `json:"summary" doc:"The pull request now: what pr.summary gives of it."`
	Commit                 PullRequestAtCommit       `json:"commit" doc:"What was read of one commit. After a push that is the commit before, until GitHub has been asked again."`
	Body                   string                    `json:"body"`
	Labels                 []PullRequestLabel        `json:"labels"`
	Reviewers              []PullRequestReviewer     `json:"reviewers"`
	Comments               []PullRequestComment      `json:"comments"`
	CommentsTruncated      bool                      `json:"commentsTruncated"`
	ReviewThreads          []PullRequestReviewThread `json:"reviewThreads" doc:"Their lines, and what is outdated, are of the diff of commit."`
	ReviewThreadsTruncated bool                      `json:"reviewThreadsTruncated"`
	MergeCommitSHA         string                    `json:"mergeCommitSha"`
	MergedBy               string                    `json:"mergedBy"`
	ClosedAt               time.Time                 `json:"closedAt,omitzero"`
	NodeID                 string                    `json:"nodeId"`
	ViewerCanUpdate        bool                      `json:"viewerCanUpdate"`
	FetchedAt              time.Time                 `json:"fetchedAt,omitzero"`
	LastError              string                    `json:"lastError"`
	ViewerPermission       RepoPermission            `json:"viewerPermission,omitempty"`
	LabelsTruncated        bool                      `json:"labelsTruncated"`
	ReviewersTruncated     bool                      `json:"reviewersTruncated"`
	MergeMethodsAllowed    []MergeMethod             `json:"mergeMethodsAllowed"`
	AutoMergeEnabled       bool                      `json:"autoMergeEnabled"`
	DefaultBranch          string                    `json:"defaultBranch"`
	AutoMergeAllowed       bool                      `json:"autoMergeAllowed"`
	AutoMergeMethod        MergeMethod               `json:"autoMergeMethod,omitempty"`
	FetchFailed            bool                      `json:"fetchFailed"`
	Refreshing             bool                      `json:"refreshing"`
	ViewerCanClose         bool                      `json:"viewerCanClose"`
	ViewerCanReopen        bool                      `json:"viewerCanReopen"`
}

// RepoPermission is what the user may do in a repository.
type RepoPermission string

func (RepoPermission) Values() []string {
	return []string{"admin", "maintain", "write", "triage", "read"}
}

// PullRequestAtCommit is what was read of one commit of a pull request, all of it of that
// commit. The fields that a PullRequest has too have the same names. They are equal to the
// summary's while the commit is the pull request's head.
type PullRequestAtCommit struct {
	HeadSHA            string              `json:"headSha" doc:"The commit. A merge, auto-merge or review of what is shown here takes it as its headSha."`
	IsHead             bool                `json:"isHead" doc:"Whether it is still the pull request's head. If not, what belongs to the new one is on its way."`
	BaseSHA            string              `json:"baseSha"`
	Checks             *CheckRollup        `json:"checks,omitempty" doc:"The check runs, counted."`
	CheckRuns          []CheckRun          `json:"checkRuns"`
	CheckRunsTruncated bool                `json:"checkRunsTruncated"`
	Mergeable          Mergeable           `json:"mergeable,omitempty"`
	MergeStateStatus   MergeStateStatus    `json:"mergeStateStatus,omitempty"`
	Additions          int32               `json:"additions"`
	Deletions          int32               `json:"deletions"`
	ChangedFiles       int32               `json:"changedFiles"`
	Commits            []PullRequestCommit `json:"commits" doc:"The last 100 of the branch up to it, oldest first."`
	CommitCount        int32               `json:"commitCount" doc:"All of them."`
}

type PullRequestLabel struct {
	Name  string `json:"name"`
	Color string `json:"color"`
}

type PullRequestReviewer struct {
	Login       string                 `json:"login"`
	IsTeam      bool                   `json:"isTeam"`
	State       PullRequestReviewState `json:"state,omitempty"`
	SubmittedAt time.Time              `json:"submittedAt,omitzero"`
	Requested   bool                   `json:"requested"`
	Stale       bool                   `json:"stale" doc:"The review is of another commit than commit.headSha."`
	AvatarURL   string                 `json:"avatarUrl"`
	IsBot       bool                   `json:"isBot"`
}

type PullRequestCommit struct {
	SHA         string    `json:"sha"`
	Headline    string    `json:"headline"`
	AuthorLogin string    `json:"authorLogin"`
	AuthorName  string    `json:"authorName"`
	CommittedAt time.Time `json:"committedAt,omitzero"`
}

type PullRequestComment struct {
	ID              string                 `json:"id"`
	Kind            PullRequestCommentKind `json:"kind"`
	Author          string                 `json:"author"`
	AuthorIsBot     bool                   `json:"authorIsBot"`
	AuthorAvatarURL string                 `json:"authorAvatarUrl"`
	Body            string                 `json:"body"`
	CreatedAt       time.Time              `json:"createdAt,omitzero"`
	URL             string                 `json:"url"`
	Path            string                 `json:"path"`
	ReviewState     PullRequestReviewState `json:"reviewState,omitempty"`
	ReviewID        string                 `json:"reviewId"`
}

type PullRequestCommentKind string

func (PullRequestCommentKind) Values() []string {
	return []string{"issue-comment", "review", "review-comment"}
}

type PullRequestReviewThread struct {
	ID                string               `json:"id"`
	Path              string               `json:"path"`
	Line              int32                `json:"line"`
	Side              DiffSide             `json:"side,omitempty"`
	IsResolved        bool                 `json:"isResolved"`
	IsOutdated        bool                 `json:"isOutdated"`
	Comments          []PullRequestComment `json:"comments"`
	CommentsTruncated bool                 `json:"commentsTruncated"`
}

type DiffSide string

func (DiffSide) Values() []string {
	return []string{"base", "head"}
}

type CheckRun struct {
	Name        string          `json:"name"`
	Workflow    string          `json:"workflow"`
	Status      CheckStatus     `json:"status,omitempty"`
	Conclusion  CheckConclusion `json:"conclusion,omitempty"`
	URL         string          `json:"url"`
	Description string          `json:"description"`
	StartedAt   time.Time       `json:"startedAt,omitzero"`
	CompletedAt time.Time       `json:"completedAt,omitzero"`
	App         string          `json:"app"`
}

type CheckStatus string

func (CheckStatus) Values() []string {
	return []string{"queued", "in-progress", "completed", "waiting", "pending", "requested"}
}

type CheckConclusion string

func (CheckConclusion) Values() []string {
	return []string{"success", "failure", "neutral", "cancelled", "skipped", "timed-out", "action-required", "stale", "startup-failure"}
}

type GetBranchPullRequestsResponse struct {
	PullRequests []PullRequest `json:"pullRequests"`
	FetchedAt    time.Time     `json:"fetchedAt,omitzero"`
	LastError    string        `json:"lastError"`
}

type ListReviewerCandidatesResponse struct {
	Candidates []ReviewerCandidate `json:"candidates"`
}

type ReviewerCandidate struct {
	ID          string       `json:"id"`
	Kind        ReviewerKind `json:"kind"`
	Login       string       `json:"login"`
	Name        string       `json:"name"`
	AvatarURL   string       `json:"avatarUrl"`
	IsRequested bool         `json:"isRequested"`
}

type ReviewerKind string

func (ReviewerKind) Values() []string {
	return []string{"user", "team"}
}
