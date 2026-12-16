package pageapi

import "time"

// The pull requests of GitHub, as the user sees them.
var (
	// PRViewer is pr.viewer.
	PRViewer = watch[None, GetViewerResponse]("pr.viewer", AnyPage, "The GitHub account the user is signed in to.")
	// PRDashboard is pr.dashboard.
	PRDashboard = watch[PRDashboardArgs, GetDashboardResponse]("pr.dashboard", AnyPage, "The user's pull requests, the reviews asked of them and their recent activity. Each poll moves fetchedAt and projectsFetchedAt, so a watch of all of it gets every row again about once a minute. One that selects the lists without the times hears only when a row changed.")
	// PRSummary is pr.summary.
	PRSummary = watch[PullRequestTarget, PullRequest]("pr.summary", AnyPage, "One pull request as a row of pr.dashboard has it, without its description, conversations and checks. Costs no request of its own for one that the daemon knows.")
	// PRBranch is pr.branch.
	PRBranch = watch[PRBranchArgs, GetBranchPullRequestsResponse]("pr.branch", AnyPage, "The user's pull requests for one branch of a repository.")
	// PRDetail is pr.detail.
	PRDetail = watch[PullRequestTarget, GetPullRequestDetailResponse]("pr.detail", AnyPage, "One pull request with its reviews, conversations, commits and checks. summary is the pull request now, as pr.summary gives it. commit has the checks, the commits, the diff's size and the mergeability, all of the one commit that it names: after a push that is the one before, until GitHub has been asked again.")
	// PRReviewers is pr.reviewers.
	PRReviewers = watch[PRReviewersArgs, ListReviewerCandidatesResponse]("pr.reviewers", AnyPage, "Who can be asked to review a pull request, narrowed by a search.")
	// PRDiff is pr.diff.
	PRDiff = readFixed[PRDiffArgs, DiffPart]("pr.diff", AnyPage, "One part of a pull request's patch at a given head commit. Give baseSha too for the patch of exactly those two commits.")
	// PRFile is pr.file.
	PRFile = readFixed[PRFileArgs, PullRequestFile]("pr.file", AnyPage, "One file of the head repository at a pull request's head commit.")
	// PRImage is pr.image.
	PRImage = read[PRImageArgs, PullRequestImage]("pr.image", AnyPage, "A GitHub-hosted raster image from the current pull request.")
	// PRChecks is pr.checks.
	PRChecks = watch[PRChecksArgs, PullRequestChecks]("pr.checks", AnyPage, "A pull request's checks. Without a target they are those of a thread's pull request: the thread of a plugin's tab, or the one that asks at the command line. While they run, a watch gives a new value each time they move, and fetchedAt moves with each.")

	// PRRefresh is pr.refresh.
	PRRefresh = action[PullRequestTarget, None]("pr.refresh", AnyPage, "Fetches the pull request from GitHub now.")
	// PRReady is pr.ready.
	PRReady = action[PullRequestTarget, None]("pr.ready", AnyPage, "Marks a draft ready for review.")
	// PRDraft is pr.draft.
	PRDraft = action[PullRequestTarget, None]("pr.draft", AnyPage, "Turns the pull request back into a draft.")
	// PRClose is pr.close.
	PRClose = action[PullRequestTarget, None]("pr.close", AnyPage, "Closes the pull request.")
	// PRReopen is pr.reopen.
	PRReopen = action[PullRequestTarget, None]("pr.reopen", AnyPage, "Reopens the pull request.")
	// PRRevert is pr.revert.
	PRRevert = action[PullRequestTarget, *RevertOutcome]("pr.revert", AnyPage, "Opens a pull request that reverts a merged one.")
	// PRMerge is pr.merge.
	PRMerge = action[PRMergeArgs, *MergeOutcome]("pr.merge", AnyPage, "Merges the pull request if its head is still the commit shown.")
	// PRAutoMerge is pr.auto-merge.
	PRAutoMerge = action[PRAutoMergeArgs, None]("pr.auto-merge", AnyPage, "Merges the pull request once its requirements are met, or stops waiting with off.")
	// PRReview is pr.review.
	PRReview = action[PRReviewArgs, *ReviewOutcome]("pr.review", AnyPage, "Submits a review. Only an approval may leave the body out.")
	// PRReviewRequest is pr.review.request.
	PRReviewRequest = action[PRReviewRequestArgs, None]("pr.review.request", AnyPage, "Asks somebody for a review, or takes the request back.")
	// PRComment is pr.comment.
	PRComment = action[PRCommentArgs, None]("pr.comment", AnyPage, "Comments on the pull request.")
	// PRCheckbox is pr.checkbox.
	PRCheckbox = action[PRCheckboxArgs, None]("pr.checkbox", AnyPage, "Ticks or clears a task in the description.")

	// PRShow is pr.show.
	PRShow = navigation[PullRequestTarget, NavigationResult]("pr.show", AnyPage, "Opens the pull request in a tab.")
	// PRDiffShow is pr.diff.show.
	PRDiffShow = navigation[PRDiffShowArgs, NavigationResult]("pr.diff.show", AnyPage, "Opens the pull request's diff in a tab, at a file.")
	// PRSearchOpen is pr.search.open.
	PRSearchOpen = navigation[PRSearchOpenArgs, None]("pr.search.open", AnyPage, "Opens the dashboard's project search on GitHub.")
	// PRGithubOpen is pr.github.open.
	PRGithubOpen = navigation[PullRequestTarget, None]("pr.github.open", AnyPage, "Opens the pull request on GitHub.")
	// PRLinkOpen is pr.link.open.
	PRLinkOpen = navigation[PRLinkOpenArgs, None]("pr.link.open", AnyPage, "Opens a link found in this pull request. Other sites require a host prompt.")
	// PRLinkCopy is pr.link.copy.
	PRLinkCopy = navigation[PullRequestTarget, None]("pr.link.copy", AnyPage, "Copies the pull request's link.")
	// PRBranchCopy is pr.branch.copy.
	PRBranchCopy = navigation[PullRequestRevision, None]("pr.branch.copy", AnyPage, "Copies the host's branch name for the expected head.")
	// PRThreadLink is pr.thread.link.
	PRThreadLink = navigation[PullRequestTarget, None]("pr.thread.link", AnyPage, "Links the pull request to a thread the user picks.")
	// PRThreadAsk is pr.thread.ask.
	PRThreadAsk = navigation[PullRequestTarget, None]("pr.thread.ask", AnyPage, "Asks a thread the user picks about the pull request.")
	// PRThreadExplain is pr.thread.explain.
	PRThreadExplain = navigation[PullRequestTarget, None]("pr.thread.explain", AnyPage, "Has a thread the user picks explain the pull request.")
	// PRThreadFix is pr.thread.fix.
	PRThreadFix = navigation[PullRequestTarget, None]("pr.thread.fix", AnyPage, "Has a thread the user picks fix the review's findings.")
	// PRThreadTask is pr.thread.task.
	PRThreadTask = navigation[PRThreadTaskArgs, None]("pr.thread.task", AnyPage, "Gives a thread the user picks one task of the pull request.")
)

// PullRequestTarget names a pull request.
type PullRequestTarget struct {
	Repo   string `json:"repo" doc:"owner/name"`
	Number int32  `json:"number" min:"1"`
}

// PullRequestRevision names a pull request at one head commit.
type PullRequestRevision struct {
	PullRequestTarget
	HeadSHA string `json:"headSha" doc:"The full commit."`
}

// PRDashboardArgs are pr.dashboard's.
type PRDashboardArgs struct {
	Projects bool `json:"projects,omitempty" doc:"Also the pull requests of the user's projects, by anyone."`
}

// PRBranchArgs are pr.branch's.
type PRBranchArgs struct {
	Repo   string `json:"repo" doc:"owner/name"`
	Branch string `json:"branch" doc:"The head branch."`
}

// PRReviewersArgs are pr.reviewers's.
type PRReviewersArgs struct {
	PullRequestTarget
	Query string `json:"query,omitempty"`
}

// PRDiffArgs are pr.diff's.
type PRDiffArgs struct {
	PullRequestRevision
	BaseSHA  string `json:"baseSha,omitempty" doc:"The full base commit, commit.baseSha of pr.detail. The same head has another patch when its base moves, so without it the host keeps no prefetched patch."`
	Part     int    `json:"part,omitempty" min:"0" doc:"Counted from 0. A later part needs the first one's revision."`
	Revision string `json:"revision,omitempty"`
}

// PRFileArgs are pr.file's.
type PRFileArgs struct {
	PullRequestRevision
	Path string `json:"path" doc:"Relative to the repository."`
}

// PRImageArgs are pr.image's.
type PRImageArgs struct {
	PullRequestTarget
	URL string `json:"url"`
}

// PRChecksArgs are pr.checks's: a pull request, or without one that of the tab's thread.
type PRChecksArgs struct {
	// Pages were first told to spell it as the command of the same name does.
	Repo   string `json:"repo,omitempty" doc:"owner/name" was:"repo-slug"`
	Number *int32 `json:"number,omitempty" min:"1"`
	Thread Thread `json:"thread,omitempty"`
}

// PRMergeArgs are pr.merge's.
type PRMergeArgs struct {
	PullRequestTarget
	Method       MergeMethod `json:"method"`
	HeadSHA      string      `json:"headSha" doc:"The full commit whose checks and diff the user was shown: commit.headSha of pr.detail."`
	DeleteBranch bool        `json:"deleteBranch,omitempty"`
}

// PRAutoMergeArgs are pr.auto-merge's: off alone, or a method and the head commit.
type PRAutoMergeArgs struct {
	PullRequestTarget
	Off     bool        `json:"off,omitempty"`
	Method  MergeMethod `json:"method,omitempty"`
	HeadSHA string      `json:"headSha,omitempty" doc:"Needed unless off: as pr.merge's."`
}

// PRReviewArgs are pr.review's.
type PRReviewArgs struct {
	PullRequestTarget
	Verdict ReviewVerdict `json:"verdict"`
	Body    string        `json:"body,omitempty" max:"65536" doc:"Markdown."`
	HeadSHA string        `json:"headSha" doc:"The full commit that the user reviewed: that of the diff, or commit.headSha of pr.detail. The review is of that commit, and refused when the pull request has new ones."`
}

// PRReviewRequestArgs are pr.review.request's.
type PRReviewRequestArgs struct {
	PullRequestTarget
	Login     string         `json:"login"`
	Kind      ReviewerChoice `json:"kind,omitempty"`
	Requested *bool          `json:"requested,omitempty" doc:"False takes the request back."`
}

// PRCommentArgs are pr.comment's.
type PRCommentArgs struct {
	PullRequestTarget
	Body string `json:"body" max:"65536" doc:"Markdown."`
}

// PRCheckboxArgs are pr.checkbox's.
type PRCheckboxArgs struct {
	PullRequestTarget
	Index   int32  `json:"index" min:"0" doc:"Counted from 0, in the description."`
	Text    string `json:"text" doc:"The task as shown."`
	Checked bool   `json:"checked"`
}

// PRDiffShowArgs are pr.diff.show's.
type PRDiffShowArgs struct {
	PullRequestTarget
	Path string `json:"path,omitempty"`
}

// PRSearchOpenArgs are pr.search.open's.
type PRSearchOpenArgs struct {
	Kind ProjectSearch `json:"kind"`
}

// PRLinkOpenArgs are pr.link.open's.
type PRLinkOpenArgs struct {
	PullRequestTarget
	URL string `json:"url"`
}

// PRThreadTaskArgs are pr.thread.task's.
type PRThreadTaskArgs struct {
	PullRequestTarget
	Kind PullRequestTaskKind `json:"kind"`
}

// MergeMethod is how to merge.
type MergeMethod string

func (MergeMethod) Values() []string { return []string{"merge", "squash", "rebase"} }

// ReviewVerdict is what a review says.
type ReviewVerdict string

func (ReviewVerdict) Values() []string { return []string{"approve", "comment", "request-changes"} }

// ReviewerChoice is what a login names.
type ReviewerChoice string

func (ReviewerChoice) Values() []string { return []string{"user", "team"} }

// ProjectSearch is one of the dashboard's two searches.
type ProjectSearch string

func (ProjectSearch) Values() []string { return []string{"open", "merged"} }

// PullRequestTaskKind is something a pull request needs done.
type PullRequestTaskKind string

func (PullRequestTaskKind) Values() []string {
	return []string{"checks", "review", "conversations", "conflicts", "behind", "review-request"}
}

// DiffPart is pr.diff's result.
type DiffPart struct {
	Revision  string `json:"revision"`
	HeadSHA   string `json:"headSha"`
	BaseSHA   string `json:"baseSha"`
	Truncated bool   `json:"truncated"`
	More      bool   `json:"more"`
	Contents  []byte `json:"contents" doc:"Base64 bytes. A single UTF-8 character can span two parts."`
}

// PullRequestFile is pr.file's result.
type PullRequestFile struct {
	Contents  []byte `json:"contents" doc:"Base64 bytes."`
	Truncated bool   `json:"truncated"`
	Binary    bool   `json:"binary"`
	NotFound  bool   `json:"notFound"`
}

// PullRequestImage is pr.image's result.
type PullRequestImage struct {
	MIME     string `json:"mime"`
	Contents []byte `json:"contents" doc:"Base64 bytes."`
}

// PullRequestChecks is pr.checks's result.
type PullRequestChecks struct {
	Repo      string             `json:"repo"`
	Number    int32              `json:"number"`
	URL       string             `json:"url,omitempty"`
	HeadSHA   string             `json:"headSha,omitempty"`
	FetchedAt time.Time          `json:"fetchedAt,omitzero"`
	LastError string             `json:"lastError,omitempty" doc:"Why the checks are older than they should be."`
	Checks    []PullRequestCheck `json:"checks"`

	ChecksTruncated bool `json:"checksTruncated,omitempty" doc:"The commit has more checks than are listed, so the listed ones do not say that all passed."`
}

// PullRequestCheck is one check of pr.checks.
type PullRequestCheck struct {
	Name        string    `json:"name"`
	Workflow    string    `json:"workflow,omitempty"`
	Status      string    `json:"status" doc:"queued, in_progress, completed, waiting, pending or requested."`
	Conclusion  string    `json:"conclusion,omitempty" doc:"Once completed: success, failure, neutral, cancelled, skipped, timed_out, action_required, stale or startup_failure."`
	App         string    `json:"app,omitempty" doc:"The GitHub App that ran it."`
	Provider    string    `json:"provider" doc:"The app, github-actions, or status for a commit status."`
	URL         string    `json:"url,omitempty"`
	StartedAt   time.Time `json:"startedAt,omitzero"`
	CompletedAt time.Time `json:"completedAt,omitzero"`
}

// MergeOutcome is pr.merge's result, null when the host could not tell.
type MergeOutcome struct {
	Merged        bool `json:"merged"`
	BranchDeleted bool `json:"branchDeleted"`
}

// ReviewOutcome is pr.review's result: the commit that was reviewed.
type ReviewOutcome struct {
	CommitSHA string `json:"commitSha"`
}

// RevertOutcome is pr.revert's result: the pull request it opened.
type RevertOutcome struct {
	Number int32 `json:"number" min:"1"`
}

// NavigationResult says which tab a navigation ended in.
type NavigationResult struct {
	Existing bool `json:"existing" doc:"The tab was already open."`
	Focused  bool `json:"focused"`
}
