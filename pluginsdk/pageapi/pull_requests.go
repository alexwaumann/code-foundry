package pageapi

import "time"

// gitHubWrite is how long a change of a pull request takes (Takes): the app makes them one at a
// time, in the order they were asked for, and each of its requests to GitHub may take 30 s.
const gitHubWrite = 2 * time.Minute

// The pull requests of GitHub, as the user sees them.
var (
	// PRList is pr.list.
	PRList = watch[PRListArgs, PullRequestList]("pr.list", AnyPage, "The pull requests the app knows: the user's own, those that ask them for a review, those they reviewed, those merged lately, those of the user's projects, or those of one branch. From the app's polls, which follow what is watched: a watch of the user's lists gets every row again about once a minute, as fetchedAt moves, and one that selects the rows without the times hears only when a row changed.")
	// PRGet is pr.get.
	PRGet = watch[PRGetArgs, PullRequestDetail]("pr.get", AnyPage, "One pull request with its reviews, conversations, commits and checks: the one named, or else that of a thread. pullRequest is the pull request now, as pr.list has it. commit has the checks, the commits, the diff's size and the mergeability, all of the one commit that it names: after a push that is the one before, until GitHub has been asked again. What is read is what is selected: pullRequest alone costs no request for a pull request that the app knows, pullRequest with commit.sha, commit.current, commit.checks, fetchedAt and error asks GitHub only for the checks, and anything else for all of it.")
	// PRReviewers is pr.reviewers.
	PRReviewers = watch[PRReviewersArgs, ReviewerCandidates]("pr.reviewers", AnyPage, "Who can be asked to review a pull request, narrowed by a search.")
	// PRImage is pr.image.
	PRImage = read[PRImageArgs, PullRequestImage]("pr.image", AnyPage, "A GitHub-hosted raster image from the current pull request.")

	// PRDraft is pr.draft.
	PRDraft = action[PRDraftArgs, None]("pr.draft", AnyPage, changes("pr.get", "pr.list"), "Turns the pull request into a draft, or with draft: false marks it ready for review.", takes(gitHubWrite))
	// PRClose is pr.close.
	PRClose = action[PRCloseArgs, None]("pr.close", AnyPage, changes("pr.get", "pr.list"), "Closes the pull request, or with closed: false opens it again.", takes(gitHubWrite))
	// PRRevert is pr.revert.
	PRRevert = action[PullRequestTarget, *RevertOutcome]("pr.revert", AnyPage, changes("pr.list"), "Opens a pull request that reverts a merged one.", takes(gitHubWrite))
	// PRMerge is pr.merge.
	PRMerge = action[PRMergeArgs, *MergeOutcome]("pr.merge", AnyPage, changes("pr.get", "pr.list", "project.list"), "Merges the pull request if its head is still the commit shown. With ask the app's merge dialog asks the user how, and whether the branch goes, with what the call gives filled in; it merges now or when ready, as the pull request allows, and the call answers with what it did.", takes(UserWait+CallTime))
	// PRAutoMerge is pr.auto-merge.
	PRAutoMerge = action[PRAutoMergeArgs, None]("pr.auto-merge", AnyPage, changes("pr.get", "pr.list"), "Merges the pull request once its requirements are met, or stops waiting with on: false.", takes(gitHubWrite))
	// PRReview is pr.review.
	PRReview = action[PRReviewArgs, *ReviewOutcome]("pr.review", AnyPage, changes("pr.get", "pr.list", "pr.reviewers"), "Submits a review. Only an approval may leave the body out. With ask the app's review dialog asks the user for the verdict and the text, with what the call gives filled in, and the call answers with the review once it is posted.", takes(UserWait+CallTime))
	// PRRequestReview is pr.request-review.
	PRRequestReview = action[PRRequestReviewArgs, None]("pr.request-review", AnyPage, changes("pr.get", "pr.list", "pr.reviewers"), "Asks somebody for a review, or takes the request back.", takes(gitHubWrite))
	// PRComment is pr.comment.
	PRComment = action[PRCommentArgs, None]("pr.comment", AnyPage, changes("pr.get", "pr.list"), "Comments on the pull request. With ask the app's comment dialog asks the user for the text, which the call's body fills in, and the call answers once the comment is posted.", takes(UserWait+CallTime))
	// PRCheckbox is pr.checkbox.
	PRCheckbox = action[PRCheckboxArgs, None]("pr.checkbox", AnyPage, changes("pr.get", "pr.list"), "Ticks or clears a task in the description.", takes(gitHubWrite))

	// PROpen is pr.open.
	PROpen = navigation[PullRequestTarget, NavigationResult]("pr.open", AnyPage, changes(), "Opens the pull request in a tab.")
)

// PullRequestTarget names a pull request.
type PullRequestTarget struct {
	Repo   string `json:"repo" doc:"owner/name"`
	Number int32  `json:"number" min:"1"`
}

// PRListArgs are pr.list's. A pull request has to match all that is given.
type PRListArgs struct {
	Repo     string           `json:"repo,omitempty" doc:"owner/name: only that repository's."`
	Branch   string           `json:"branch,omitempty" doc:"With repo: only those whose head is this branch, of any relation."`
	Relation PRRelation       `json:"relation,omitempty" doc:"Which list: the user's own (authored), those that ask them for a review, those they reviewed, those merged in the last 7 days, or those of the user's projects that none of the other lists has. Left out: the first four together. Not with branch."`
	State    PullRequestState `json:"state,omitempty"`
	Query    string           `json:"query,omitempty" max:"256" doc:"Only those whose title has each of these words, or whose number is this."`
	Fresh    bool             `json:"fresh,omitempty" doc:"Ask GitHub again now rather than wait for the next poll. A watch gets what the polls bring."`
	Limit    *int32           `json:"limit,omitempty" min:"1" doc:"At most this many: more says whether there are others. All of them if left out."`
}

// PRRelation is how a pull request is the user's.
type PRRelation string

func (PRRelation) Values() []string {
	return []string{"authored", "review-requested", "reviewed", "merged", "project"}
}

// PRGetArgs are pr.get's: a pull request, or without one that of a thread.
type PRGetArgs struct {
	Repo   string `json:"repo,omitempty" doc:"owner/name"`
	Number *int32 `json:"number,omitempty" min:"1"`
	Thread Thread `json:"thread,omitempty" doc:"Without repo and number: the thread whose pull request it is, that of its branch or else the newest one it linked. With them: the thread that asks, which work answers for. The thread of a plugin's tab, or the one that asks at the command line, if left out."`
	Fresh  bool   `json:"fresh,omitempty" doc:"Ask GitHub again now. When that fails the answer is the app's copy with error saying why, and a copy that is still current stays without it for others. A watch gets what the polls bring."`
}

// PRReviewersArgs are pr.reviewers's.
type PRReviewersArgs struct {
	PullRequestTarget
	Query string `json:"query,omitempty"`
}

// PRImageArgs are pr.image's.
type PRImageArgs struct {
	PullRequestTarget
	URL string `json:"url"`
}

// PRMergeArgs are pr.merge's.
type PRMergeArgs struct {
	PullRequestTarget
	Method       MergeMethod `json:"method"`
	HeadSHA      string      `json:"head" doc:"The full commit whose checks and diff the user was shown: commit.sha of pr.get."`
	DeleteBranch bool        `json:"deleteBranch,omitempty"`
}

// PRAutoMergeArgs are pr.auto-merge's: on: false alone, or a method and the head commit.
type PRAutoMergeArgs struct {
	PullRequestTarget
	On      *bool       `json:"on,omitempty" doc:"false: turn it off. true if left out."`
	Method  MergeMethod `json:"method,omitempty"`
	HeadSHA string      `json:"head,omitempty" doc:"Needed to turn it on: as pr.merge's."`
}

// PRReviewArgs are pr.review's.
type PRReviewArgs struct {
	PullRequestTarget
	Verdict ReviewVerdict `json:"verdict"`
	Body    string        `json:"body,omitempty" max:"65536" doc:"Markdown."`
	HeadSHA string        `json:"head" doc:"The full commit that the user reviewed: that of the diff, or commit.sha of pr.get. The review is of that commit, and refused when the pull request has new ones."`
}

// PRDraftArgs are pr.draft's.
type PRDraftArgs struct {
	PullRequestTarget
	Draft *bool `json:"draft,omitempty" doc:"false: mark it ready for review. true if left out."`
}

// PRCloseArgs are pr.close's.
type PRCloseArgs struct {
	PullRequestTarget
	Closed *bool `json:"closed,omitempty" doc:"false: open it again. true if left out."`
}

// PRRequestReviewArgs are pr.request-review's.
type PRRequestReviewArgs struct {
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

// PullRequestLinked is thread.pr.link's result.
type PullRequestLinked struct {
	Thread      ThreadSummary     `json:"thread"`
	Linked      bool              `json:"linked" doc:"The link is new. false: the thread had it already, or it was taken off."`
	Removed     bool              `json:"removed,omitempty" doc:"With linked=false: the thread had the link, and no longer has it. It stays off either way."`
	PullRequest LinkedPullRequest `json:"pullRequest" doc:"The link as the thread has it; taken off, the pull request."`
}

// PullRequestTaskResult is pr.task's result: where the task went.
type PullRequestTaskResult struct {
	ThreadID        string `json:"threadId" doc:"The thread that the task went to, or that started for it."`
	ViaThreadID     string `json:"viaThreadId,omitempty" doc:"The thread named, when the task went on from it to the thread that its link to the pull request came through (threadId)."`
	Sent            bool   `json:"sent" doc:"The task went into a thread that was there, as a message. false: a thread started for it."`
	Ordinal         int    `json:"ordinal,omitempty" doc:"The sent message's item ordinal, for thread.wait's after. Left out when a thread started."`
	ProjectID       string `json:"projectId,omitempty" doc:"Where a new thread runs. Left out when sent."`
	WorktreePath    string `json:"worktreePath,omitempty" doc:"The checkout that a new thread runs in. Left out when sent."`
	CreatedWorktree bool   `json:"createdWorktree,omitempty" doc:"A worktree was made on the head branch for the new thread."`
	Cloned          bool   `json:"cloned,omitempty" doc:"No project was a clone of the repository, so it was cloned first."`
	ReviewHeadSHA   string `json:"reviewHeadSha,omitempty" doc:"For a review, the head commit that the thread was linked as a review of. Left out when the link failed (reviewLinkError) or for another kind."`
	ReviewLinkError string `json:"reviewLinkError,omitempty" doc:"Why the thread could not be linked as the review."`
	ReviewedSince   string `json:"reviewedSince,omitempty" doc:"For a review sent into a thread that reviewed an earlier head, that head: the task was a re-review of what changed since."`
	Opened          bool   `json:"opened,omitempty" doc:"A review that threadId was handed already for this head: nothing was sent and nothing started."`
}

// MergeMethod is how to merge.
type MergeMethod string

func (MergeMethod) Values() []string { return []string{"merge", "squash", "rebase"} }

// ReviewVerdict is what a review says.
type ReviewVerdict string

func (ReviewVerdict) Values() []string { return []string{"approve", "comment", "request-changes"} }

// PullRequestImage is pr.image's result.
type PullRequestImage struct {
	MIME     string `json:"mime"`
	Contents []byte `json:"contents" doc:"Base64 bytes."`
}

// MergeOutcome is pr.merge's result, null when the host could not tell.
type MergeOutcome struct {
	Merged        bool `json:"merged"`
	BranchDeleted bool `json:"branchDeleted"`
	// AutoMerge: GitHub's auto-merge was turned on instead, from the app's merge dialog's
	// Merge when ready; it merges once the pull request's requirements pass.
	AutoMerge bool `json:"autoMerge"`
}

// ReviewOutcome is pr.review's result: the commit that was reviewed.
type ReviewOutcome struct {
	CommitSHA string `json:"commitSha"`
}

// RevertOutcome is pr.revert's result: the pull request it opened.
type RevertOutcome struct {
	Number int32 `json:"number" min:"1"`
}

// PullRequestCreated is pr.create's result: the push and the pull request as a git operation, whose
// url is the pull request's.
type PullRequestCreated struct {
	GitOp
	ThreadLink *PullRequestThreadLink `json:"threadLink,omitempty" doc:"What linking the pull request to the thread it is for did. Left out when no thread asked."`
}

// PullRequestThreadLink is what linking a pull request that an action opened to the thread it is
// for did, as thread.pr.link links one.
type PullRequestThreadLink struct {
	ThreadID string `json:"threadId"`
	Linked   bool   `json:"linked" doc:"False when the thread had the pull request already, or the link failed."`
	Repo     string `json:"repo,omitempty" doc:"owner/name"`
	Number   int32  `json:"number,omitempty"`
	URL      string `json:"url"`
	Error    string `json:"error,omitempty" doc:"Why the link failed. The pull request is open all the same."`
}

// NavigationResult says which tab a navigation ended in.
type NavigationResult struct {
	Existing bool `json:"existing" doc:"The tab was already open."`
	Focused  bool `json:"focused"`
}
