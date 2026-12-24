package pageapi

// The pull requests of GitHub, as the user sees them.
var (
	// PRList is pr.list.
	PRList = watch[PRListArgs, PullRequestList]("pr.list", AnyPage, "The pull requests the app knows: the user's own, those that ask them for a review, those they reviewed, those merged lately, those of the user's projects, or those of one branch. From the app's polls, which follow what is watched: a watch of the user's lists gets every row again about once a minute, as fetchedAt moves, and one that selects the rows without the times hears only when a row changed.")
	// PRGet is pr.get.
	PRGet = watch[PRGetArgs, PullRequestDetail]("pr.get", AnyPage, "One pull request with its reviews, conversations, commits and checks: the one named, or else that of a thread. pullRequest is the pull request now, as pr.list has it. commit has the checks, the commits, the diff's size and the mergeability, all of the one commit that it names: after a push that is the one before, until GitHub has been asked again. What is read is what is selected: pullRequest alone costs no request for a pull request that the app knows, pullRequest with commit.sha, commit.current, commit.checks, fetchedAt and error asks GitHub only for the checks, and anything else for all of it.")
	// PRReviewers is pr.reviewers.
	PRReviewers = watch[PRReviewersArgs, ReviewerCandidates]("pr.reviewers", AnyPage, "Who can be asked to review a pull request, narrowed by a search.")
	// PRDiff is pr.diff.
	PRDiff = readFixed[PRDiffArgs, DiffPart]("pr.diff", AnyPage, "One part of a pull request's patch at a given head commit. Give baseSha too for the patch of exactly those two commits.")
	// PRFile is pr.file.
	PRFile = readFixed[PRFileArgs, PullRequestFile]("pr.file", AnyPage, "One file of the head repository at a pull request's head commit.")
	// PRImage is pr.image.
	PRImage = read[PRImageArgs, PullRequestImage]("pr.image", AnyPage, "A GitHub-hosted raster image from the current pull request.")

	// PRDraft is pr.draft.
	PRDraft = action[PRDraftArgs, None]("pr.draft", AnyPage, changes("pr.get", "pr.list"), "Turns the pull request into a draft, or with draft: false marks it ready for review.")
	// PRClose is pr.close.
	PRClose = action[PRCloseArgs, None]("pr.close", AnyPage, changes("pr.get", "pr.list"), "Closes the pull request, or with closed: false opens it again.")
	// PRRevert is pr.revert.
	PRRevert = action[PullRequestTarget, *RevertOutcome]("pr.revert", AnyPage, changes("pr.list"), "Opens a pull request that reverts a merged one.")
	// PRMerge is pr.merge.
	PRMerge = action[PRMergeArgs, *MergeOutcome]("pr.merge", AnyPage, changes("pr.get", "pr.list", "repo.activity"), "Merges the pull request if its head is still the commit shown.")
	// PRAutoMerge is pr.auto-merge.
	PRAutoMerge = action[PRAutoMergeArgs, None]("pr.auto-merge", AnyPage, changes("pr.get", "pr.list"), "Merges the pull request once its requirements are met, or stops waiting with on: false.")
	// PRReview is pr.review.
	PRReview = action[PRReviewArgs, *ReviewOutcome]("pr.review", AnyPage, changes("pr.get", "pr.list", "pr.reviewers"), "Submits a review. Only an approval may leave the body out.")
	// PRRequestReview is pr.request-review.
	PRRequestReview = action[PRRequestReviewArgs, None]("pr.request-review", AnyPage, changes("pr.get", "pr.list", "pr.reviewers"), "Asks somebody for a review, or takes the request back.")
	// PRComment is pr.comment.
	PRComment = action[PRCommentArgs, None]("pr.comment", AnyPage, changes("pr.get", "pr.list"), "Comments on the pull request.")
	// PRCheckbox is pr.checkbox.
	PRCheckbox = action[PRCheckboxArgs, None]("pr.checkbox", AnyPage, changes("pr.get", "pr.list"), "Ticks or clears a task in the description.")

	// PROpen is pr.open.
	PROpen = navigation[PullRequestTarget, NavigationResult]("pr.open", AnyPage, changes(), "Opens the pull request in a tab.")
	// PRDiffShow is pr.diff.show.
	PRDiffShow = navigation[PRDiffShowArgs, NavigationResult]("pr.diff.show", AnyPage, changes(), "Opens the pull request's diff in a tab, at a file.")
	// PRTask is pr.task.
	PRTask = navigation[PRTaskArgs, None]("pr.task", AnyPage, changes("thread.get", "thread.list", "thread.mcp", "thread.transcript"), "Gives an agent something to do about the pull request, in a thread that the user picks or a new one.")
	// ThreadPRLink is thread.pr.link.
	ThreadPRLink = navigation[ThreadPRLinkArgs, None]("thread.pr.link", AnyPage, changes("thread.get", "thread.list"), "Links the pull request to a thread that the user picks.")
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
	Thread Thread `json:"thread,omitempty" doc:"Without repo and number: the thread whose pull request it is, that of its branch or else the newest one it linked. The thread of a plugin's tab, or the one that asks at the command line, if left out."`
	Fresh  bool   `json:"fresh,omitempty" doc:"Ask GitHub again now. A watch gets what the polls bring."`
}

// PRReviewersArgs are pr.reviewers's.
type PRReviewersArgs struct {
	PullRequestTarget
	Query string `json:"query,omitempty"`
}

// PRDiffArgs are pr.diff's.
type PRDiffArgs struct {
	PullRequestRevision
	BaseSHA string `json:"baseSha,omitempty" doc:"The full base commit, commit.baseSha of pr.get. The same head has another patch when its base moves, so without it the host keeps no prefetched patch."`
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

// PRDiffShowArgs are pr.diff.show's.
type PRDiffShowArgs struct {
	PullRequestTarget
	Path string `json:"path,omitempty"`
}

// PRTaskArgs are pr.task's. From a page the user picks the thread, or a new one.
type PRTaskArgs struct {
	PullRequestTarget
	Kind PullRequestTaskKind `json:"kind"`
	Pick *bool               `json:"pick,omitempty" doc:"The user picks the thread. A page cannot choose one itself, so only true, which is also what is left out."`
}

// ThreadPRLinkArgs are thread.pr.link's. From a page the user picks the thread.
type ThreadPRLinkArgs struct {
	PullRequestTarget
	Pick *bool `json:"pick,omitempty" doc:"The user picks the thread. A page cannot choose one itself, so only true, which is also what is left out."`
}

// MergeMethod is how to merge.
type MergeMethod string

func (MergeMethod) Values() []string { return []string{"merge", "squash", "rebase"} }

// ReviewVerdict is what a review says.
type ReviewVerdict string

func (ReviewVerdict) Values() []string { return []string{"approve", "comment", "request-changes"} }

// PullRequestTaskKind is something to do about a pull request: answer a question about it,
// explain it, review it, fix what a review found, or one of what it needs.
type PullRequestTaskKind string

func (PullRequestTaskKind) Values() []string {
	return []string{"ask", "explain", "review", "findings", "checks", "changes", "conversations", "conflicts", "behind"}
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
