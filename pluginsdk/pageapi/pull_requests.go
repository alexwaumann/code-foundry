package pageapi

import "time"

// The pull requests of GitHub, as the user sees them.
var (
	// PRViewer is pr.viewer.
	PRViewer = watch[None, Viewer]("pr.viewer", AnyPage, "The GitHub account the user is signed in to.")
	// PRDashboard is pr.dashboard.
	PRDashboard = watch[PRDashboardArgs, Dashboard]("pr.dashboard", AnyPage, "The user's pull requests, the reviews asked of them and their recent activity. Each poll moves fetchedAt and projectsFetchedAt, so a watch of all of it gets every row again about once a minute. One that selects the lists without the times hears only when a row changed.")
	// PRGet is pr.get.
	PRGet = watch[PullRequestTarget, PullRequest]("pr.get", AnyPage, "One pull request as a row of pr.dashboard has it, without its description, conversations and checks. Costs no request of its own for one that the daemon knows.")
	// PRBranch is pr.branch.
	PRBranch = watch[PRBranchArgs, BranchPullRequests]("pr.branch", AnyPage, "The user's pull requests for one branch of a repository.")
	// PRDetail is pr.detail.
	PRDetail = watch[PullRequestTarget, PullRequestDetail]("pr.detail", AnyPage, "One pull request with its reviews, conversations, commits and checks. pullRequest is the pull request now, as pr.get gives it. commit has the checks, the commits, the diff's size and the mergeability, all of the one commit that it names: after a push that is the one before, until GitHub has been asked again.")
	// PRReviewers is pr.reviewers.
	PRReviewers = watch[PRReviewersArgs, ReviewerCandidates]("pr.reviewers", AnyPage, "Who can be asked to review a pull request, narrowed by a search.")
	// PRDiff is pr.diff.
	PRDiff = readFixed[PRDiffArgs, DiffPart]("pr.diff", AnyPage, "One part of a pull request's patch at a given head commit. Give baseSha too for the patch of exactly those two commits.")
	// PRFile is pr.file.
	PRFile = readFixed[PRFileArgs, PullRequestFile]("pr.file", AnyPage, "One file of the head repository at a pull request's head commit.")
	// PRImage is pr.image.
	PRImage = read[PRImageArgs, PullRequestImage]("pr.image", AnyPage, "A GitHub-hosted raster image from the current pull request.")
	// PRChecks is pr.checks.
	PRChecks = watch[PRChecksArgs, PullRequestChecks]("pr.checks", AnyPage, "A pull request's checks. Without repo and number they are those of a thread's pull request: the thread of a plugin's tab, or the one that asks at the command line. While they run, a watch gives a new value each time they move, and fetchedAt moves with each.")

	// PRRefresh is pr.refresh.
	PRRefresh = action[PullRequestTarget, None]("pr.refresh", AnyPage, changes("pr.branch", "pr.checks", "pr.dashboard", "pr.detail", "pr.get"), "Fetches the pull request from GitHub now.")
	// PRReady is pr.ready.
	PRReady = action[PullRequestTarget, None]("pr.ready", AnyPage, changes("pr.branch", "pr.dashboard", "pr.detail", "pr.get"), "Marks a draft ready for review.")
	// PRDraft is pr.draft.
	PRDraft = action[PullRequestTarget, None]("pr.draft", AnyPage, changes("pr.branch", "pr.dashboard", "pr.detail", "pr.get"), "Turns the pull request back into a draft.")
	// PRClose is pr.close.
	PRClose = action[PullRequestTarget, None]("pr.close", AnyPage, changes("pr.branch", "pr.dashboard", "pr.detail", "pr.get"), "Closes the pull request.")
	// PRReopen is pr.reopen.
	PRReopen = action[PullRequestTarget, None]("pr.reopen", AnyPage, changes("pr.branch", "pr.dashboard", "pr.detail", "pr.get"), "Reopens the pull request.")
	// PRRevert is pr.revert.
	PRRevert = action[PullRequestTarget, *RevertOutcome]("pr.revert", AnyPage, changes("pr.branch", "pr.dashboard"), "Opens a pull request that reverts a merged one.")
	// PRMerge is pr.merge.
	PRMerge = action[PRMergeArgs, *MergeOutcome]("pr.merge", AnyPage, changes("pr.branch", "pr.dashboard", "pr.detail", "pr.get", "repo.activity"), "Merges the pull request if its head is still the commit shown.")
	// PRAutoMerge is pr.auto-merge.
	PRAutoMerge = action[PRAutoMergeArgs, None]("pr.auto-merge", AnyPage, changes("pr.branch", "pr.dashboard", "pr.detail", "pr.get"), "Merges the pull request once its requirements are met, or stops waiting with on: false.")
	// PRReview is pr.review.
	PRReview = action[PRReviewArgs, *ReviewOutcome]("pr.review", AnyPage, changes("pr.branch", "pr.dashboard", "pr.detail", "pr.get", "pr.reviewers"), "Submits a review. Only an approval may leave the body out.")
	// PRReviewRequest is pr.review.request.
	PRReviewRequest = action[PRReviewRequestArgs, None]("pr.review.request", AnyPage, changes("pr.branch", "pr.dashboard", "pr.detail", "pr.get", "pr.reviewers"), "Asks somebody for a review, or takes the request back.")
	// PRComment is pr.comment.
	PRComment = action[PRCommentArgs, None]("pr.comment", AnyPage, changes("pr.branch", "pr.dashboard", "pr.detail", "pr.get"), "Comments on the pull request.")
	// PRCheckbox is pr.checkbox.
	PRCheckbox = action[PRCheckboxArgs, None]("pr.checkbox", AnyPage, changes("pr.branch", "pr.dashboard", "pr.detail", "pr.get"), "Ticks or clears a task in the description.")

	// PRShow is pr.show.
	PRShow = navigation[PullRequestTarget, NavigationResult]("pr.show", AnyPage, changes(), "Opens the pull request in a tab.")
	// PRDiffShow is pr.diff.show.
	PRDiffShow = navigation[PRDiffShowArgs, NavigationResult]("pr.diff.show", AnyPage, changes(), "Opens the pull request's diff in a tab, at a file.")
	// PRSearchOpen is pr.search.open.
	PRSearchOpen = navigation[PRSearchOpenArgs, None]("pr.search.open", AnyPage, changes(), "Opens the dashboard's project search on GitHub.")
	// PRGithubOpen is pr.github.open.
	PRGithubOpen = navigation[PullRequestTarget, None]("pr.github.open", AnyPage, changes(), "Opens the pull request on GitHub.")
	// PRLinkOpen is pr.link.open.
	PRLinkOpen = navigation[PRLinkOpenArgs, None]("pr.link.open", AnyPage, changes(), "Opens a link found in this pull request. Other sites require a host prompt.")
	// PRLinkCopy is pr.link.copy.
	PRLinkCopy = navigation[PullRequestTarget, None]("pr.link.copy", AnyPage, changes(), "Copies the pull request's link.")
	// PRBranchCopy is pr.branch.copy.
	PRBranchCopy = navigation[PullRequestRevision, None]("pr.branch.copy", AnyPage, changes(), "Copies the host's branch name for the expected head.")
	// PRThreadLink is pr.thread.link.
	PRThreadLink = navigation[PullRequestTarget, None]("pr.thread.link", AnyPage, changes("thread.get", "thread.list"), "Links the pull request to a thread the user picks.")
	// PRThreadAsk is pr.thread.ask.
	PRThreadAsk = navigation[PullRequestTarget, None]("pr.thread.ask", AnyPage, changes("thread.get", "thread.list", "thread.transcript"), "Asks a thread the user picks about the pull request.")
	// PRThreadExplain is pr.thread.explain.
	PRThreadExplain = navigation[PullRequestTarget, None]("pr.thread.explain", AnyPage, changes("thread.get", "thread.list", "thread.transcript"), "Has a thread the user picks explain the pull request.")
	// PRThreadFix is pr.thread.fix.
	PRThreadFix = navigation[PullRequestTarget, None]("pr.thread.fix", AnyPage, changes("thread.get", "thread.list", "thread.transcript"), "Has a thread the user picks fix the review's findings.")
	// PRThreadTask is pr.thread.task.
	PRThreadTask = navigation[PRThreadTaskArgs, None]("pr.thread.task", AnyPage, changes("thread.get", "thread.list", "thread.transcript"), "Gives a thread the user picks one task of the pull request.")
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
	Projects bool `json:"projects,omitempty" doc:"Fill in projects: the pull requests of the user's projects, by anyone."`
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
	BaseSHA string `json:"baseSha,omitempty" doc:"The full base commit, commit.baseSha of pr.detail. The same head has another patch when its base moves, so without it the host keeps no prefetched patch."`
	Offset  int    `json:"offset,omitempty" min:"0" doc:"The byte to begin at: the next of the part before. It needs that part's etag."`
	Etag    string `json:"etag,omitempty" doc:"The etag of the part before, with offset. If the patch is another one by now, the error is changed: start again without the two."`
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
	Repo   string `json:"repo,omitempty" doc:"owner/name"`
	Number *int32 `json:"number,omitempty" min:"1"`
	Thread Thread `json:"thread,omitempty"`
}

// PRMergeArgs are pr.merge's.
type PRMergeArgs struct {
	PullRequestTarget
	Method       MergeMethod `json:"method"`
	HeadSHA      string      `json:"headSha" doc:"The full commit whose checks and diff the user was shown: commit.sha of pr.detail."`
	DeleteBranch bool        `json:"deleteBranch,omitempty"`
}

// PRAutoMergeArgs are pr.auto-merge's: on: false alone, or a method and the head commit.
type PRAutoMergeArgs struct {
	PullRequestTarget
	On      *bool       `json:"on,omitempty" doc:"false: turn it off. true if left out."`
	Method  MergeMethod `json:"method,omitempty"`
	HeadSHA string      `json:"headSha,omitempty" doc:"Needed to turn it on: as pr.merge's."`
}

// PRReviewArgs are pr.review's.
type PRReviewArgs struct {
	PullRequestTarget
	Verdict ReviewVerdict `json:"verdict"`
	Body    string        `json:"body,omitempty" max:"65536" doc:"Markdown."`
	HeadSHA string        `json:"headSha" doc:"The full commit that the user reviewed: that of the diff, or commit.sha of pr.detail. The review is of that commit, and refused when the pull request has new ones."`
}

// PRReviewRequestArgs are pr.review.request's.
type PRReviewRequestArgs struct {
	PullRequestTarget
	Login     string       `json:"login"`
	Kind      ReviewerKind `json:"kind,omitempty"`
	Requested *bool        `json:"requested,omitempty" doc:"false: take the request back. true if left out."`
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
	Text    string `json:"text,omitempty" doc:"The task as shown: its source line after the box. Left out, it is empty. Refused unless it still reads the same."`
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

// ProjectSearch is one of the dashboard's two searches.
type ProjectSearch string

func (ProjectSearch) Values() []string { return []string{"open", "merged"} }

// PullRequestTaskKind is something a pull request needs done.
type PullRequestTaskKind string

func (PullRequestTaskKind) Values() []string {
	return []string{"checks", "review", "conversations", "conflicts", "behind", "review-request"}
}

// DiffPart is pr.diff's result: a part of a patch, up to 1 MiB. The patch is in text, cut between
// characters, so that the parts put together are the patch. A part that is not valid UTF-8, or
// too long as text, has its bytes in contents.
type DiffPart struct {
	Etag      string `json:"etag" doc:"Names the one patch that this is a part of. The next part takes it."`
	HeadSHA   string `json:"headSha"`
	BaseSHA   string `json:"baseSha"`
	Truncated bool   `json:"truncated" doc:"GitHub's patch was too long to be sent whole, so files at its end are missing."`
	Size      int    `json:"size" doc:"The whole patch's, in bytes."`
	Next      int    `json:"next,omitempty" doc:"The offset of the next part. Left out in the last one."`
	FileContents
}

// PullRequestFile is pr.file's result: up to 1 MiB of the file, and nothing of it when the
// commit does not have it.
type PullRequestFile struct {
	Exists    bool `json:"exists" doc:"False when the commit has no file at the path."`
	Binary    bool `json:"binary" doc:"The file is not text. Its bytes are in contents."`
	Truncated bool `json:"truncated" doc:"Only the beginning of the file is here."`
	FileContents
}

// PullRequestImage is pr.image's result.
type PullRequestImage struct {
	MIME     string `json:"mime"`
	Contents []byte `json:"contents" doc:"Base64 bytes."`
}

// PullRequestChecks is pr.checks's result: the checks of a pull request's head.
type PullRequestChecks struct {
	Repo      string    `json:"repo" doc:"owner/name"`
	Number    int32     `json:"number"`
	URL       string    `json:"url,omitempty"`
	HeadSHA   string    `json:"headSha,omitempty"`
	Checks    Checks    `json:"checks"`
	FetchedAt time.Time `json:"fetchedAt,omitzero"`
	Error     string    `json:"error,omitempty" doc:"Why the checks are older than they should be: the last fetch failed."`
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
