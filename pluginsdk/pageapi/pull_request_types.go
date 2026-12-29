package pageapi

import "time"

// These are the results of the pull request reads. Their names, fields and spelling are
// what plugins are written against: a field can be added, and then every plugin gets it, but
// one that is renamed or removed breaks them. The host's own messages have more and may
// change; a field that is not here must not reach a page.

// Person is somebody on GitHub. Where the account was deleted, the person is left out.
type Person struct {
	Login     string `json:"login"`
	Name      string `json:"name,omitempty"`
	AvatarURL string `json:"avatarUrl,omitempty"`
	Bot       bool   `json:"bot,omitempty" doc:"Left out where GitHub did not say, as for the author of a pull request."`
}

// Account is the GitHub account that the user is signed in to.
type Account struct {
	Login     string `json:"login"`
	Name      string `json:"name,omitempty"`
	AvatarURL string `json:"avatarUrl,omitempty"`
	URL       string `json:"url,omitempty"`
}

// Reviewer is somebody who can be asked for a review: a user, which may be a bot, or a team.
type Reviewer struct {
	Kind      ReviewerKind `json:"kind"`
	Login     string       `json:"login" doc:"A user's login, or a team's as org/team."`
	ID        string       `json:"id,omitempty" doc:"GitHub's node id, where the read has it."`
	Name      string       `json:"name,omitempty"`
	AvatarURL string       `json:"avatarUrl,omitempty"`
	Bot       bool         `json:"bot,omitempty"`
}

// ReviewerKind is what a reviewer is.
type ReviewerKind string

func (ReviewerKind) Values() []string { return []string{"user", "team"} }

// Review is one submitted review.
type Review struct {
	Author      *Person     `json:"author,omitempty" doc:"Left out for a deleted account."`
	State       ReviewState `json:"state,omitempty" doc:"Left out when it is one that this version of the app does not know."`
	SubmittedAt time.Time   `json:"submittedAt,omitzero"`
	CommitSHA   string      `json:"commitSha,omitempty" doc:"The head that was reviewed."`
}

// ReviewState is what a review says.
type ReviewState string

func (ReviewState) Values() []string {
	return []string{"pending", "commented", "approved", "changes-requested", "dismissed"}
}

// Check is one check of a commit: a check run, or a commit status.
type Check struct {
	ID            string          `json:"id" doc:"Which check of the commit it is, the same in every read, so that a check that changed is told from a new one (a job run again is a new one): a check run's GitHub node id, a commit status's name, as a commit has one status of each name."`
	CheckRunID    int             `json:"checkRunId,omitempty" doc:"GitHub's number of the check run, which its REST API takes; of GitHub Actions, the job's. Left out for a commit status."`
	WorkflowRunID int             `json:"workflowRunId,omitempty" doc:"GitHub's number of the run of GitHub Actions that the job is part of: its logs, re-runs and page. Left out for other checks."`
	Name          string          `json:"name"`
	Workflow      string          `json:"workflow,omitempty" doc:"Of a job of GitHub Actions."`
	App           string          `json:"app,omitempty" doc:"The GitHub App that ran it. Left out for a commit status."`
	Provider      string          `json:"provider" doc:"The app, github-actions, or status for a commit status."`
	Status        CheckStatus     `json:"status,omitempty"`
	Conclusion    CheckConclusion `json:"conclusion,omitempty" doc:"Once it is completed."`
	Description   string          `json:"description,omitempty" doc:"A commit status's."`
	URL           string          `json:"url,omitempty"`
	StartedAt     time.Time       `json:"startedAt,omitzero"`
	EndedAt       time.Time       `json:"endedAt,omitzero"`
}

// CheckStatus is how far a check is.
type CheckStatus string

func (CheckStatus) Values() []string {
	return []string{"queued", "in-progress", "completed", "waiting", "pending", "requested"}
}

// CheckConclusion is how a check ended.
type CheckConclusion string

func (CheckConclusion) Values() []string {
	return []string{"success", "failure", "neutral", "cancelled", "skipped", "timed-out", "action-required", "stale", "startup-failure"}
}

// CheckRollup is the checks of a commit, counted.
type CheckRollup struct {
	State   CheckRollupState `json:"state,omitempty" doc:"Left out when there are no checks."`
	Total   int32            `json:"total"`
	Passed  int32            `json:"passed"`
	Failed  int32            `json:"failed" doc:"Also errors, time-outs, cancelled ones and those that need an action."`
	Pending int32            `json:"pending"`
	Skipped int32            `json:"skipped" doc:"Also neutral and stale ones."`
}

// CheckRollupState is the state of a commit's checks together, in GitHub's words.
type CheckRollupState string

func (CheckRollupState) Values() []string {
	return []string{"pending", "success", "failure", "error", "expected"}
}

// Checks are the checks of a commit: counted, and listed.
type Checks struct {
	CheckRollup
	Items []Check `json:"items" doc:"Those that failed first."`
	More  bool    `json:"more" doc:"The commit has more checks than are listed, so the listed ones do not say that all passed."`
	Error string  `json:"error,omitempty" doc:"Why the list is cut short, when a page of it could not be read."`
	// MayAppearUntil tells "none yet" from "none".
	MayAppearUntil time.Time `json:"mayAppearUntil,omitzero" doc:"There are no checks, but the open pull request was opened, pushed to or otherwise changed so recently that GitHub may not have listed them: read again then before you take it for one without checks. Left out when there are checks, and once that time has passed."`
}

// PullRequest is one pull request as the lists have it: the rows of pr.list and of project.list's activity,
// and pullRequest of pr.get.
type PullRequest struct {
	Repo   string `json:"repo" doc:"owner/name"`
	Number int32  `json:"number"`
	ID     string `json:"id,omitempty" doc:"GitHub's node id: the same pull request also when its repository has another name. Left out until it has been read."`
	URL    string `json:"url"`
	// Revision is a whole number that grows when a field changes. Of two answers about one pull
	// request, from any operations, the one with the higher revision is the newer.
	Revision float64 `json:"revision"`
	Partial  bool    `json:"partial" doc:"Only that it exists, and that it changed, is known so far: the title and the rest are left out, or 0, until GitHub has been asked again."`

	Title           string           `json:"title,omitempty" doc:"Left out while partial, and so are the branches."`
	State           PullRequestState `json:"state,omitempty" doc:"Left out while partial."`
	Draft           bool             `json:"draft"`
	Author          *Person          `json:"author,omitempty" doc:"Left out for a deleted account, and while partial."`
	CrossRepository bool             `json:"crossRepository" doc:"The head branch is in a fork."`
	Head            PullRequestHead  `json:"head"`
	Base            PullRequestBase  `json:"base"`

	Checks      *CheckRollup       `json:"checks,omitempty" doc:"Of the head. Left out when they are not known."`
	Review      PullRequestReviews `json:"review"`
	Mergeable   Mergeable          `json:"mergeable,omitempty"`
	MergeStatus MergeStatus        `json:"mergeStatus,omitempty"`

	Status PullRequestStatus `json:"status,omitempty" doc:"What it waits for, the most pressing. Left out when it is not open, and while partial."`
	Needs  []PullRequestNeed `json:"needs" doc:"What of it the user should do, the most pressing first: their review of somebody else's, or what their own needs of its author. Empty when nothing."`

	Additions    int32 `json:"additions"`
	Deletions    int32 `json:"deletions"`
	ChangedFiles int32 `json:"changedFiles"`
	CommentCount int32 `json:"commentCount" doc:"Comments on the conversation and on lines."`
	ReviewCount  int32 `json:"reviewCount" doc:"Submitted reviews."`

	CreatedAt time.Time `json:"createdAt,omitzero"`
	UpdatedAt time.Time `json:"updatedAt,omitzero"`
	MergedAt  time.Time `json:"mergedAt,omitzero"`
}

// PullRequestStatus is what an open pull request waits for, the most pressing: in this order, the
// first five being the author's to do.
type PullRequestStatus string

func (PullRequestStatus) Values() []string {
	return []string{"conflicts", "checks-failing", "changes-requested", "behind", "blocked", "draft", "awaiting-review", "no-reviewers", "checks-running", "ready", "open"}
}

// PullRequestNeed is one thing that a pull request needs of the user. Each kind but blocked is
// the kind of pr.task that hands it to a thread.
type PullRequestNeed struct {
	Kind        PullRequestNeedKind `json:"kind"`
	Reason      ReviewReason        `json:"reason,omitempty" doc:"Why a review is needed. Left out for the other kinds."`
	PushedSince bool                `json:"pushedSince,omitempty" doc:"Of changes: the author pushed after every review that asked for them, which still stand until the reviewer reviews again or the review is dismissed."`
}

// PullRequestNeedKind is what a pull request needs of the user: their review of somebody else's,
// or of their own conflicts resolved, failing checks fixed, the changes asked for, the branch
// brought up to date, or what else keeps GitHub from merging it.
type PullRequestNeedKind string

func (PullRequestNeedKind) Values() []string {
	return []string{"review", "conflicts", "checks", "changes", "behind", "blocked"}
}

// ReviewReason is why a pull request needs the user's review: asked by name, asked through a team
// they are in, changed since their review, or their review was dismissed.
type ReviewReason string

func (ReviewReason) Values() []string {
	return []string{"requested", "team", "new-commits", "dismissed"}
}

// PullRequestHead is where a pull request's changes are.
type PullRequestHead struct {
	Repo   string `json:"repo,omitempty" doc:"owner/name. Left out when the fork is gone, or for a closed pull request, which is read with less."`
	Branch string `json:"branch,omitempty"`
	SHA    string `json:"sha" doc:"The head now. Where pr.get's checks or commits are shown too, a merge and a review take its commit.sha."`
}

// PullRequestBase is where a pull request's changes go.
type PullRequestBase struct {
	Branch string `json:"branch,omitempty"`
	SHA    string `json:"sha,omitempty" doc:"The base branch's commit as GitHub last compared the pull request: the old side of its diff is the merge base of this and the head."`
}

// PullRequestReviews is what the reviews of a pull request come to.
type PullRequestReviews struct {
	Decision  ReviewDecision `json:"decision,omitempty" doc:"Left out where no review is required, and for a closed pull request."`
	Requested Reviewers      `json:"requested" doc:"Who is asked for one and has not given it: the first 10."`
	Latest    Reviews        `json:"latest" doc:"Each reviewer's latest review: the first 10."`
}

// Reviewers is a list of reviewers that GitHub may have more of than it gives.
type Reviewers struct {
	Items []Reviewer `json:"items"`
	More  bool       `json:"more"`
	Total *int32     `json:"total,omitempty" doc:"How many GitHub has. Left out where it was not counted, as for a closed pull request."`
}

// Reviews is a list of reviews that GitHub may have more of than it gives.
type Reviews struct {
	Items []Review `json:"items"`
	More  bool     `json:"more"`
	Total *int32   `json:"total,omitempty" doc:"How many GitHub has. Left out where it was not counted, as for a closed pull request."`
}

// ReviewDecision is what the reviews of a pull request come to.
type ReviewDecision string

func (ReviewDecision) Values() []string {
	return []string{"approved", "changes-requested", "review-required"}
}

// Mergeable is whether a pull request can be merged without conflicts.
type Mergeable string

func (Mergeable) Values() []string {
	return []string{"mergeable", "conflicting", "unknown"}
}

// MergeStatus is GitHub's word for whether a pull request can be merged now, with its branch
// protection and checks.
type MergeStatus string

func (MergeStatus) Values() []string {
	return []string{"behind", "blocked", "clean", "dirty", "has-hooks", "unknown", "unstable", "draft"}
}

// PullRequestState is whether a pull request is open.
type PullRequestState string

func (PullRequestState) Values() []string {
	return []string{"open", "closed", "merged"}
}

// PullRequests is a list of pull requests that GitHub has more of than it gives.
type PullRequests struct {
	Items []PullRequest `json:"items" doc:"Most recently updated first."`
	More  bool          `json:"more"`
	Total int32         `json:"total" doc:"How many GitHub has."`
}

// PullRequestList is pr.list's result: the pull requests that match, and whose lists they are.
type PullRequestList struct {
	Items     []PullRequest `json:"items" doc:"Most recently updated first."`
	More      bool          `json:"more" doc:"There are more than are here: GitHub has more of one list than it gives, or limit cut it."`
	Total     int32         `json:"total" doc:"How many match. Of one relation without repo, state and query, how many GitHub has."`
	SearchURL string        `json:"searchUrl,omitempty" doc:"The same search on GitHub, for the projects' list in one state."`

	Account       *Account       `json:"account,omitempty" doc:"Who the lists are of. Left out until it is known."`
	Authenticated bool           `json:"authenticated"`
	Disabled      bool           `json:"disabled" doc:"The setting github.dashboards_enabled is off: the user's lists are empty and not polled."`
	TrackedRepos  []string       `json:"trackedRepos" doc:"The repositories of the user's projects, in lower case. The user's lists are not cut to them."`
	Stats         *ActivityStats `json:"stats,omitempty"`
	FetchedAt     time.Time      `json:"fetchedAt,omitzero" doc:"When the list was read from GitHub."`
	Error         string         `json:"error,omitempty" doc:"Why the last fetch of the list failed: it is the last good one then. Or why the account is not known."`
}

// ActivityStats is the user's activity on GitHub month by month.
type ActivityStats struct {
	Months        []MonthActivity `json:"months" doc:"The last six months, the current one first."`
	CommitsSource CommitsSource   `json:"commitsSource,omitempty" doc:"What commits counts: those that a search finds, or where that gives none the contributions of the user's profile."`
	FetchedAt     time.Time       `json:"fetchedAt,omitzero"`
	Error         string          `json:"error,omitempty"`
}

// CommitsSource is where GitHub's numbers of commits are from.
type CommitsSource string

func (CommitsSource) Values() []string { return []string{"search", "contributions"} }

// MonthActivity is the activity of one month.
type MonthActivity struct {
	Month   string `json:"month" doc:"YYYY-MM"`
	Commits int32  `json:"commits"`
	Merged  int32  `json:"merged"`
}

// PullRequestDetail is pr.get's result: the pull request as it is now, what was read of one
// commit of it, and what belongs to neither.
type PullRequestDetail struct {
	PullRequest PullRequest         `json:"pullRequest" doc:"The pull request now, as pr.list has it."`
	Commit      PullRequestAtCommit `json:"commit" doc:"What was read of one commit. After a push that is the commit before, until GitHub has been asked again."`

	Body          string                   `json:"body" doc:"Markdown, as written. It can be \"\"."`
	Labels        PullRequestLabels        `json:"labels"`
	Reviewers     PullRequestReviewers     `json:"reviewers"`
	Comments      PullRequestComments      `json:"comments"`
	ReviewThreads PullRequestReviewThreads `json:"reviewThreads" doc:"Their lines, and what is outdated, are of the diff of commit."`

	DefaultBranch  string      `json:"defaultBranch,omitempty" doc:"The repository's. Left out when it is not known."`
	Viewer         ViewerScope `json:"viewer"`
	Merging        Merging     `json:"merging"`
	Work           Work        `json:"work" doc:"Where pr.task sends a task about it when no thread is named, for whoever asks. Of a thread's agent, never that thread."`
	MergedBy       *Person     `json:"mergedBy,omitempty"`
	MergeCommitSHA string      `json:"mergeCommitSha,omitempty"`
	ClosedAt       time.Time   `json:"closedAt,omitzero"`

	FetchedAt  time.Time `json:"fetchedAt,omitzero"`
	Refreshing bool      `json:"refreshing" doc:"GitHub is being asked again, and this is the copy from before."`
	Error      string    `json:"error,omitempty" doc:"Why this is the copy from before: the last fetch failed, or the one that this fresh read asked for."`
}

// PullRequestAtCommit is what was read of one commit of a pull request, all of it of that
// commit. The fields that a PullRequest has too have the same names, and are equal to those of
// pullRequest while the commit is its head.
type PullRequestAtCommit struct {
	SHA          string             `json:"sha" doc:"The commit. A merge, auto-merge or review of what is shown here takes it as its head."`
	BaseSHA      string             `json:"baseSha,omitempty"`
	Current      bool               `json:"current" doc:"Whether it is still the pull request's head. If not, what belongs to the new one is on its way."`
	Checks       Checks             `json:"checks"`
	Commits      PullRequestCommits `json:"commits" doc:"Up to it, oldest first."`
	Additions    int32              `json:"additions"`
	Deletions    int32              `json:"deletions"`
	ChangedFiles int32              `json:"changedFiles"`
	Mergeable    Mergeable          `json:"mergeable,omitempty"`
	MergeStatus  MergeStatus        `json:"mergeStatus,omitempty"`
}

// PullRequestCommits are the commits of a pull request.
type PullRequestCommits struct {
	Items []Commit `json:"items" doc:"The last 100."`
	More  bool     `json:"more"`
	Total int32    `json:"total"`
}

// PullRequestLabels are the labels of a pull request.
type PullRequestLabels struct {
	Items []PullRequestLabel `json:"items" doc:"The first 20."`
	More  bool               `json:"more"`
}

// PullRequestLabel is one label of a pull request.
type PullRequestLabel struct {
	Name  string `json:"name"`
	Color string `json:"color" doc:"Hex, without #."`
}

// PullRequestReviewers are the reviewers of a pull request.
type PullRequestReviewers struct {
	Items []PullRequestReviewer `json:"items" doc:"Those asked first, then by their latest review, the newest first."`
	More  bool                  `json:"more"`
}

// PullRequestReviewer is one reviewer of a pull request: asked for a review, one who gave one,
// or both.
type PullRequestReviewer struct {
	Reviewer
	State       ReviewState `json:"state,omitempty" doc:"Of the latest review. Left out while there is none."`
	SubmittedAt time.Time   `json:"submittedAt,omitzero"`
	Requested   bool        `json:"requested" doc:"Asked for a review, also again after one."`
	Stale       bool        `json:"stale" doc:"The review is of another commit than commit.sha."`
}

// PullRequestComments are the comments of a pull request, or of one thread of its review.
type PullRequestComments struct {
	Items []PullRequestComment `json:"items" doc:"The conversation's comments and reviews, the last 100 of each, oldest first. Comments on lines are in reviewThreads."`
	More  bool                 `json:"more"`
}

// PullRequestComment is one comment, or a review with its text.
type PullRequestComment struct {
	ID          string                 `json:"id"`
	Kind        PullRequestCommentKind `json:"kind"`
	Author      *Person                `json:"author,omitempty" doc:"Left out for a deleted account."`
	Body        string                 `json:"body" doc:"Markdown, as written. It can be \"\"."`
	CreatedAt   time.Time              `json:"createdAt,omitzero"`
	URL         string                 `json:"url"`
	Path        string                 `json:"path,omitempty" doc:"A comment on a line's file."`
	ReviewState ReviewState            `json:"reviewState,omitempty" doc:"A review's."`
	ReviewID    string                 `json:"reviewId,omitempty" doc:"The review that a comment on a line is part of."`
}

// PullRequestCommentKind is what a comment was written as.
type PullRequestCommentKind string

func (PullRequestCommentKind) Values() []string {
	return []string{"issue-comment", "review", "review-comment"}
}

// PullRequestReviewThreads are the threads of a pull request's reviews.
type PullRequestReviewThreads struct {
	Items []PullRequestReviewThread `json:"items" doc:"The last 50, oldest first."`
	More  bool                      `json:"more"`
}

// PullRequestReviewThread is the comments on one place in the diff.
type PullRequestReviewThread struct {
	ID       string              `json:"id"`
	Path     string              `json:"path"`
	Line     int32               `json:"line" doc:"In the diff, or where it was written when it is outdated."`
	Side     DiffSide            `json:"side,omitempty"`
	Resolved bool                `json:"resolved"`
	Outdated bool                `json:"outdated"`
	Comments PullRequestComments `json:"comments" doc:"The first 20, oldest first."`
}

// DiffSide is the side of a diff that a comment is on.
type DiffSide string

func (DiffSide) Values() []string {
	return []string{"base", "head"}
}

// ViewerScope is what the user may do with a pull request.
type ViewerScope struct {
	CanUpdate  bool           `json:"canUpdate" doc:"Write access: ask for reviews, merge, revert."`
	CanClose   bool           `json:"canClose"`
	CanReopen  bool           `json:"canReopen"`
	Permission RepoPermission `json:"permission,omitempty" doc:"In the repository. Left out when it is not known."`
}

// RepoPermission is what the user may do in a repository.
type RepoPermission string

func (RepoPermission) Values() []string {
	return []string{"admin", "maintain", "write", "triage", "read"}
}

// Merging is how a pull request can be merged, and whether the user can merge it now. pr.merge
// holds every caller to the same rule, and GitHub has the last word.
type Merging struct {
	Methods   []MergeMethod `json:"methods" doc:"Those the repository allows. Empty when they are not known."`
	AutoMerge AutoMerge     `json:"autoMerge"`
	Blocker   MergeBlocker  `json:"blocker,omitempty" doc:"What keeps the user from merging it now: pr.merge refuses it. Left out when nothing does, as far as GitHub has said."`
	Unknown   bool          `json:"unknown,omitempty" doc:"With no blocker: GitHub has not said yet whether it conflicts or what its rules ask, or the user's access is not known yet. pr.merge tries, and GitHub decides."`
	Reason    string        `json:"reason,omitempty" doc:"The blocker, or what is not known, for people to read."`
}

// Work is where the tasks about a pull request go when nobody names a thread: what pr.task does
// then, for the same caller. Only the user's own threads that link the pull request are places for
// it (those of the sidebar, and Ember's), and the thread whose agent asks is none: it asks to hand
// the work over.
type Work struct {
	Fix      WorkRoute     `json:"fix" doc:"For the tasks that push: checks, changes, conversations, conflicts and behind. They go to the thread that asks when that links the pull request, archived or not, and else to a new thread."`
	Review   WorkRoute     `json:"review" doc:"A review goes to the thread that was handed this head to review, which is opened and sent nothing; else to the one handed a review last, for what changed since; else to a new thread."`
	Reviewed *WorkReviewed `json:"reviewed,omitempty" doc:"The thread that reviews it. Left out when none does."`
	Clones   string        `json:"clones,omitempty" doc:"owner/name, which a new thread clones first: no project is a clone of it."`
}

// WorkRoute is where one kind of task goes, and the other places it can go.
type WorkRoute struct {
	Goes   WorkPlace   `json:"goes"`
	Places []WorkPlace `json:"places" doc:"Every place it can go, goes among them, in the order in which the app lists them."`
}

// WorkPlace is a thread that a task can go to, or a new thread.
type WorkPlace struct {
	ThreadID string `json:"threadId,omitempty" doc:"Left out for a new thread."`
	Asks     bool   `json:"asks,omitempty" doc:"It is the thread that asks."`
	Opens    bool   `json:"opens,omitempty" doc:"It was handed this head to review: pr.task names it and sends nothing."`
}

// WorkReviewed is the thread that reviews a pull request: the one handed its head, else the one
// handed a review last.
type WorkReviewed struct {
	ThreadID string `json:"threadId"`
	Head     string `json:"head,omitempty" doc:"The commit it was handed. Left out when that is not known."`
	Current  bool   `json:"current" doc:"Whether that is the head now, or nothing says that it is not."`
}

// MergeBlocker is what keeps the user from merging a pull request now: it is closed or merged, a
// draft, they have no write access, it conflicts, it is behind a base that the repository wants it
// up to date with, or required checks or reviews are missing.
type MergeBlocker string

func (MergeBlocker) Values() []string {
	return []string{"closed", "merged", "draft", "access", "conflicts", "behind", "blocked"}
}

// AutoMerge is whether GitHub merges a pull request by itself.
type AutoMerge struct {
	Allowed bool        `json:"allowed" doc:"The repository allows it."`
	Enabled bool        `json:"enabled" doc:"GitHub merges the pull request once its requirements pass."`
	Method  MergeMethod `json:"method,omitempty" doc:"While enabled."`
}

// ReviewerCandidates is pr.reviewers's result.
type ReviewerCandidates struct {
	Items []ReviewerCandidate `json:"items" doc:"Those asked already, all of them, then those who match query."`
	More  bool                `json:"more" doc:"More people match query: ask with more of the name."`
}

// ReviewerCandidate is somebody who can be asked for a review.
type ReviewerCandidate struct {
	Reviewer
	Requested bool `json:"requested" doc:"Asked already."`
}
