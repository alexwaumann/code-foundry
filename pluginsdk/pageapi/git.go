package pageapi

import "time"

// Local Git.
var (
	// WorktreeList is worktree.list.
	WorktreeList = watch[WorktreeListArgs, WorktreeListResult]("worktree.list", AnyPage, "Checkouts with their Git status, their base, and the fetch, pull or push that the app runs in them or ran last. Of one project, one checkout, a thread's, or every project's. Reading starts no Git command, and a watch is woken only by what it selects.")
	// GitChanges is git.changes.
	GitChanges = watch[CheckoutTarget, CheckoutChanges]("git.changes", AnyPage, "The files of one checkout with changes that are not committed, and an etag that moves whenever a comparison in it could have another result: a file was saved, something was staged, committed or checked out, or a branch, a tag or the base branch moved. Watch it and run git.compare again. While nothing changes it starts no Git command.")
	// GitCompare is git.compare.
	GitCompare = read[GitCompareArgs, GitComparison]("git.compare", AnyPage, "The files that differ between two sides of a checkout, with their counts. Either side is the merge base, the files on disk, the index, or any branch, tag or commit. The contents come from git.file.")
	// GitFile is git.file.
	GitFile = read[GitFileArgs, GitFileVersion]("git.file", AnyPage, "One side of one file of a checkout: up to 1 MiB of its contents. A side without the file is a result with exists false, not an error.")
	// GitLog is git.log.
	GitLog = readFixed[GitLogArgs, GitHistory]("git.log", AnyPage, "The commits that one side of a checkout has and the other does not, newest first, 500 at a time. With the sides of a git.compare they are the commits of that comparison. With commit, that one commit with its whole message: a commit never changes, so ask once.")
	// GitBranchList is git.branch.list.
	GitBranchList = watch[GitBranchListArgs, ProjectRefs]("git.branch.list", AnyPage, "A project's default branch and its branches, local ones and those of the remotes as of the app's last fetch: what the app's own picker for a side of a diff lists. Tags are not in it, and neither are commits, but a side may name them. While no branch moves, a watch starts no Git command.")
	// DiffShow is diff.show.
	DiffShow = navigation[DiffShowArgs, NavigationResult]("diff.show", AnyPage, changes(), "Opens a checkout's diff in a tab of the app, in the viewer that the user has chosen, or shows its tab if it is open. A side or a file you leave out stays as the open tab has it.")
)

// Comparing. A page watches git.changes, asks git.compare for the list at each new etag, and
// git.file for the two sides of the files on screen, with the etags from the list. It
// never shows two versions as one: git.file answers Changed once the side is another one.
// git.log has the commits between the same two sides, and git.branch.list the names to pick one by.

// WorktreeListArgs are worktree.list's. Each one given narrows the list; none gives every
// checkout of every project.
type WorktreeListArgs struct {
	Project  string `json:"project,omitempty" doc:"Only the checkouts of this project, by its id as project.list gives it."`
	Worktree string `json:"worktree,omitempty" doc:"Only this checkout, by its path. One that no project has is not-found."`
	Thread   string `json:"thread,omitempty" doc:"Only the checkouts that this thread works in, one for each of its projects, with what the thread has of each (thread) and of its workspace."`
}

// WorktreeListResult is worktree.list's result. A project whose checkouts cannot be read yet is
// the error unavailable, so an empty list never stands for a failure.
type WorktreeListResult struct {
	Items     []Worktree       `json:"items" doc:"By project, each one's main checkout first, then by path. A thread's in the order of its projects."`
	Workspace *ThreadWorkspace `json:"workspace,omitempty" doc:"With thread: the workspace it works in, if it has one."`
}

// ThreadWorkspace is the workspace that a thread works in.
type ThreadWorkspace struct {
	ID         string   `json:"id"`
	Name       string   `json:"name,omitempty" doc:"Left out when the workspace is gone."`
	Dir        string   `json:"dir,omitempty" doc:"The folder with the workspace's instructions and skills."`
	DirMissing bool     `json:"dirMissing,omitempty" doc:"That folder is not there."`
	Strays     []string `json:"strays" doc:"Files with instructions that the thread does not follow, since those of dir count."`
}

// Worktree is one checkout of a project: its main one or a linked worktree.
type Worktree struct {
	Project    string            `json:"project" doc:"Its project's id."`
	Path       string            `json:"path" doc:"The checkout's folder, absolute and with symlinks resolved. It identifies the checkout. Left out of a thread's checkout that is not known yet."`
	Main       bool              `json:"main" doc:"The repository's main checkout, not a linked worktree."`
	Managed    bool              `json:"managed" doc:"Code Foundry made this worktree."`
	Branch     string            `json:"branch,omitempty" doc:"Left out when HEAD is detached. During a rebase, status.operation.branch names the branch."`
	Head       string            `json:"head,omitempty" doc:"The full SHA of the commit checked out. Left out on a branch without a commit."`
	State      WorktreeState     `json:"state" doc:"How far status can be trusted. loading: not read yet. cached: from when the app last ran. stale: reading failed, and status is what was read before. unavailable: reading failed, and there is nothing from before. not-git: the project's folder is no Git repository, and this is that folder. missing: a thread's checkout that Git does not list, as nothing is at its path or its project is gone."`
	Error      string            `json:"error,omitempty" doc:"Why reading the status failed, when state is stale or unavailable."`
	ReadAt     time.Time         `json:"readAt,omitzero" doc:"When status was read, if state is cached or stale. A current status is kept up to date and has no time, so a watch is not woken only because it was checked again."`
	Status     *WorktreeStatus   `json:"status,omitempty" doc:"Left out when state is loading, unavailable, not-git or missing."`
	Cleanup    WorktreeCleanup   `json:"cleanup"`
	Setup      []WorktreeSetup   `json:"setup" doc:"The project's actions that ran because the worktree was made, in the order they started. The app forgets old runs, and all of them when it restarts."`
	Operations []GitOp           `json:"operations" doc:"The fetches, pulls and pushes that the app runs or will run here, in the order they were asked for, then the last one that ended here. Not what somebody does with Git elsewhere, and not the app's own fetches in between. Since the app started."`
	Thread     *WorktreeOfThread `json:"thread,omitempty" doc:"With thread: what the thread has of this checkout."`
}

// WorktreeOfThread is what a thread has of a checkout that it works in.
type WorktreeOfThread struct {
	Primary       bool   `json:"primary,omitempty" doc:"The thread runs in it."`
	Own           bool   `json:"createdWorktree,omitempty" doc:"The worktree was made for the thread. When it is missing, the next start makes it again."`
	CreatedBranch string `json:"createdBranch,omitempty" doc:"The branch it was made for."`
	Moved         bool   `json:"moved,omitempty" doc:"Another branch than that one is checked out now."`
	Instructions  string `json:"instructions,omitempty" doc:"The path of its CLAUDE.md, if it has one."`
}

// WorktreeCleanup is whether Git has a reason to keep a worktree.
type WorktreeCleanup struct {
	Removable bool   `json:"removable" doc:"Removing the worktree loses no work: the app made it, nothing in it is uncommitted, and its commits are in the base. A thread, a terminal or a workspace may still use it, and the app then keeps it."`
	Reason    string `json:"reason,omitempty" doc:"Why, or why not, for people to read, such as uncommitted changes."`
}

// WorktreeSetup is an action's run in a new worktree.
type WorktreeSetup struct {
	Action   string         `json:"action" doc:"Its name."`
	State    ActionRunState `json:"state"`
	ExitCode int32          `json:"exitCode,omitempty" doc:"Of a failed one."`
}

// WorktreeState is how far a checkout's status can be trusted.
type WorktreeState string

// The values of WorktreeState.
const (
	WorktreeLoading     WorktreeState = "loading"
	WorktreeCached      WorktreeState = "cached"
	WorktreeCurrent     WorktreeState = "current"
	WorktreeStale       WorktreeState = "stale"
	WorktreeUnavailable WorktreeState = "unavailable"
	WorktreeNotGit      WorktreeState = "not-git"
	WorktreeMissing     WorktreeState = "missing"
)

func (WorktreeState) Values() []string {
	return []string{string(WorktreeLoading), string(WorktreeCached), string(WorktreeCurrent), string(WorktreeStale), string(WorktreeUnavailable), string(WorktreeNotGit), string(WorktreeMissing)}
}

// WorktreeStatus is the state of a checkout's files and commits.
type WorktreeStatus struct {
	Staged     int32              `json:"staged" doc:"Files with staged changes. A file with both staged and unstaged changes is in both counts."`
	Modified   int32              `json:"modified" doc:"Files with unstaged changes."`
	Untracked  int32              `json:"untracked" doc:"Files that are neither tracked nor ignored, each one in a new folder too."`
	Conflicted int32              `json:"conflicted" doc:"Files with unresolved conflicts. They are in no other count."`
	Upstream   *WorktreeUpstream  `json:"upstream,omitempty" doc:"Left out when the branch has none: it was never pushed, or HEAD is detached."`
	Base       *WorktreeBase      `json:"base,omitempty" doc:"Left out when the remote's default branch is not known here."`
	Operation  *WorktreeOperation `json:"operation,omitempty" doc:"The Git operation in progress. A cached status does not tell it."`
}

// WorktreeUpstream compares a checkout's branch with the one it pushes to.
type WorktreeUpstream struct {
	Name   string `json:"name" doc:"Such as origin/feature."`
	Gone   bool   `json:"gone" doc:"It is configured and does not exist, usually because it was deleted on the remote. ahead and behind are then 0 and mean nothing."`
	Ahead  int32  `json:"ahead" doc:"Commits to push."`
	Behind int32  `json:"behind" doc:"Commits to pull, as of the app's last fetch."`
}

// WorktreeBase compares a checkout with the remote's default branch.
type WorktreeBase struct {
	Name   string `json:"name" doc:"Such as origin/main."`
	Ahead  int32  `json:"ahead" doc:"Commits the checkout has and the base does not."`
	Behind int32  `json:"behind" doc:"Commits the base has and the checkout does not, as of the app's last fetch."`
	Landed bool   `json:"landed" doc:"Everything committed here is in the base, as it is or as a rebased or squash-merged copy. Also true without any commits of its own."`
}

// WorktreeOperation is a Git operation that has not finished.
type WorktreeOperation struct {
	Kind   GitOperation `json:"kind"`
	Step   int32        `json:"step,omitempty" doc:"The patch a rebase or an am is at, from 1, if Git records it."`
	Total  int32        `json:"total,omitempty" doc:"How many patches it has."`
	Branch string       `json:"branch,omitempty" doc:"The branch being rebased."`
}

// GitOperation is a Git operation that can stop halfway.
type GitOperation string

func (GitOperation) Values() []string {
	return []string{"rebase", "am", "merge", "cherry-pick", "revert", "bisect"}
}

// CheckoutTarget names one checkout of a project.
type CheckoutTarget struct {
	Project  string `json:"project" doc:"The project's id, as project.list gives it."`
	Worktree string `json:"worktree" doc:"The checkout's path, as worktree.list gives it."`
}

// CheckoutChanges is git.changes's result.
type CheckoutChanges struct {
	Items  []ChangedFile `json:"items" doc:"The files that differ from HEAD on disk or in the index, with the untracked ones, by path. Up to 2000. Without those that file.read refuses, and those whose names are not valid UTF-8."`
	More   bool          `json:"more" doc:"There are more files. git.compare has all."`
	Error  string        `json:"error,omitempty" doc:"Why the last read of the checkout failed. The rest is then from the read before."`
	ReadAt time.Time     `json:"readAt,omitzero" doc:"When that read before was, if there is an error. Otherwise this is kept up to date and has no time, so a watch is not woken only because it was checked again."`
	Etag   string        `json:"etag" doc:"Another one whenever a comparison could have another result. Only compare it with an earlier one: what is in it may change. Some changes move it and leave your comparison as it was."`
}

// ChangedFile is a file with changes that are not committed.
type ChangedFile struct {
	Path    string     `json:"path" doc:"Relative to the checkout. A repository inside the checkout that is not added ends in /."`
	OldPath string     `json:"oldPath,omitempty" doc:"Its path in HEAD, if it was renamed or copied."`
	Status  FileChange `json:"status"`
}

// DiffSource is one side of a comparison.
type DiffSource struct {
	Kind DiffSourceKind `json:"kind" doc:"merge-base: where the checkout's branch left the base branch, worktree.list's status.base. HEAD if no base branch is known. working-tree: the files on disk, with the untracked ones. index: what is staged. ref: the commit that ref names. empty: no files at all, for the first commit of a repository."`
	Ref  string         `json:"ref,omitempty" doc:"With the kind ref, and only then: a branch, a tag, a remote's branch such as origin/main, a commit's SHA or HEAD, also followed by ~2 or ^. A range or a path in a commit is invalid."`
}

// DiffSourceKind is where a side's files come from.
type DiffSourceKind string

// The values of DiffSourceKind.
const (
	DiffMergeBase   DiffSourceKind = "merge-base"
	DiffWorkingTree DiffSourceKind = "working-tree"
	DiffIndex       DiffSourceKind = "index"
	DiffRef         DiffSourceKind = "ref"
	DiffEmpty       DiffSourceKind = "empty"
)

func (DiffSourceKind) Values() []string {
	return []string{string(DiffMergeBase), string(DiffWorkingTree), string(DiffIndex), string(DiffRef), string(DiffEmpty)}
}

// GitCompareArgs are git.compare's.
type GitCompareArgs struct {
	CheckoutTarget
	Base  *DiffSource `json:"base,omitempty" doc:"The old side. {kind: \"merge-base\"} if left out."`
	Head  *DiffSource `json:"head,omitempty" doc:"The new side. {kind: \"working-tree\"} if left out. Without both the comparison is everything the branch changed, committed or not."`
	Paths []string    `json:"paths,omitempty" doc:"Only these files and folders, relative to the checkout. They are names, not patterns. One that file.read refuses is invalid."`
	After string      `json:"after,omitempty" doc:"next of the page before, with the same other arguments. If the comparison has another result by now, the error is changed: start again without it."`
}

// DiffShowArgs are diff.show's.
type DiffShowArgs struct {
	CheckoutTarget
	Base   *DiffSource `json:"base,omitempty" doc:"The old side, as git.compare takes it. A tab that opens has {kind: \"merge-base\"} if left out."`
	Head   *DiffSource `json:"head,omitempty" doc:"The new side. A tab that opens has {kind: \"working-tree\"} if left out."`
	Path   string      `json:"path,omitempty" doc:"The file to show, as git.file takes it. The whole comparison stays listed, and a file that is not in it is no error."`
	Thread Thread      `json:"thread,omitempty"`
}

// GitComparison is git.compare's result: a page of the files, with what is the same on every
// page.
type GitComparison struct {
	Base           ResolvedSource `json:"base"`
	Head           ResolvedSource `json:"head"`
	Items          []ComparedFile `json:"items" doc:"The files, those with conflicts first, then all the others, each by path, as the app lists them. Up to 2000 on a page."`
	More           bool           `json:"more" doc:"More files follow on another page."`
	Next           string         `json:"next,omitempty" doc:"Give it to git.compare as after for the files that follow. Left out on the last page."`
	Totals         CompareTotals  `json:"totals" doc:"Of all pages."`
	SkippedNames   int            `json:"skippedNames" doc:"Files that differ and are in neither files nor totals, since their names are not valid UTF-8."`
	RefusedFiles   int            `json:"refusedFiles" doc:"Files that differ and are in neither files nor totals, since file.read refuses them too: keys, and Code Foundry's own data."`
	UnmatchedPaths []string       `json:"unmatchedPaths" doc:"Those of paths where nothing differs."`
}

// CompareTotals counts a whole comparison.
type CompareTotals struct {
	Files   int `json:"files"`
	Added   int `json:"added" doc:"Lines."`
	Deleted int `json:"deleted" doc:"Lines."`
}

// ResolvedSource is a side as the comparison found it.
type ResolvedSource struct {
	Kind   DiffSourceKind `json:"kind"`
	Ref    string         `json:"ref,omitempty" doc:"The ref as it was given. For merge-base the base branch, such as origin/main: left out when none is known, and commit is then HEAD."`
	Commit string         `json:"commit,omitempty" doc:"The full SHA. Left out for no files, and by git.compare also for the files on disk and the index. git.log gives HEAD's for those two, if there is a commit yet."`
}

// ComparedFile is a file that differs.
type ComparedFile struct {
	Path      string     `json:"path" doc:"Relative to the checkout, on the head side. A repository inside the checkout that is not added ends in /."`
	OldPath   string     `json:"oldPath,omitempty" doc:"Its path on the base side, if it was renamed or copied."`
	Status    FileChange `json:"status"`
	Added     int        `json:"added" doc:"Lines. 0 for a binary file."`
	Deleted   int        `json:"deleted"`
	Binary    bool       `json:"binary"`
	Submodule bool       `json:"submodule" doc:"A repository inside the checkout. Its text is the commit it is at."`
	BaseMode  string     `json:"baseMode,omitempty" doc:"Git's mode of the base side, if the head side has another one: 100644 is a file, 100755 an executable one, 120000 a symlink, 160000 a repository. Left out with headMode if the mode did not change, or if one side does not have the file."`
	HeadMode  string     `json:"headMode,omitempty" doc:"The same of the head side."`
	BaseEtag  string     `json:"baseEtag" doc:"Give it to git.file as etag, with the base source and oldPath, or path without one. It stays the same until that side of this file changes."`
	HeadEtag  string     `json:"headEtag" doc:"The same for the head source and path."`
}

// FileChange is how a file differs.
type FileChange string

// The values of FileChange.
const (
	FileAdded       FileChange = "added"
	FileModified    FileChange = "modified"
	FileDeleted     FileChange = "deleted"
	FileRenamed     FileChange = "renamed"
	FileCopied      FileChange = "copied"
	FileTypeChanged FileChange = "type-changed"
	FileConflicted  FileChange = "conflicted"
	FileUntracked   FileChange = "untracked"
)

func (FileChange) Values() []string {
	return []string{string(FileAdded), string(FileModified), string(FileDeleted), string(FileRenamed), string(FileCopied), string(FileTypeChanged), string(FileConflicted), string(FileUntracked)}
}

// GitFileArgs are git.file's.
type GitFileArgs struct {
	CheckoutTarget
	Source DiffSource `json:"source" doc:"The side to read. For a comparison that is its base or head argument. To pin a commit, give {kind: \"ref\", ref: commit}."`
	Path   string     `json:"path" doc:"Relative to the checkout. Never inside .git, and a file on disk never outside the checkout, also not through a symlink. What file.read refuses is invalid, on every side."`
	Etag   string     `json:"etag,omitempty" doc:"Only read the side as it was at this etag, baseEtag or headEtag of git.compare. If the side has another one by now, the error is changed: compare again."`
}

// GitFileVersion is git.file's result: up to 1 MiB of one side of the file, and nothing of it
// when the side does not have it. Of a symlink the text is its target, and of a repository in
// the checkout the commit that it is at.
type GitFileVersion struct {
	Exists    bool   `json:"exists" doc:"False when the side does not have the file."`
	Etag      string `json:"etag" doc:"Of this side of the file, also when it does not exist."`
	Size      int    `json:"size" doc:"The whole file's, in bytes."`
	Binary    bool   `json:"binary"`
	Submodule bool   `json:"submodule" doc:"The path is a repository inside the checkout, and text says which commit it is at."`
	Truncated bool   `json:"truncated" doc:"Only the beginning of the file is here. Of a file over 32 MiB it can be nothing."`
	FileContents
}

// GitLogArgs are git.log's.
type GitLogArgs struct {
	Project  string      `json:"project,omitempty" doc:"The checkout's project, by its id. Left out, the one that has the checkout."`
	Worktree string      `json:"worktree" doc:"The checkout's path, as worktree.list gives it."`
	Base     *DiffSource `json:"base,omitempty" doc:"The side whose commits are left out. {kind: \"merge-base\"} if left out. {kind: \"empty\"} leaves out none, so that the result is the whole history of head."`
	Head     *DiffSource `json:"head,omitempty" doc:"The side whose commits are listed. {kind: \"working-tree\"} if left out. The files on disk and the index both stand for HEAD, as a base too: what is not committed is no commit and is not listed."`
	Commit   string      `json:"commit,omitempty" doc:"Only this commit, by its full SHA as git.log, git.compare or worktree.list gives it, with its whole message (body). Not with base, head, after or limit."`
	After    string      `json:"after,omitempty" doc:"next of the page before, with the same other arguments. If a side is at another commit by now, the error is changed: start again without it."`
	Limit    int         `json:"limit,omitempty" doc:"At most this many commits on a page, up to 500, the default."`
}

// GitHistory is git.log's result: a page of the commits, with what is the same on every page.
type GitHistory struct {
	Base  ResolvedSource   `json:"base"`
	Head  ResolvedSource   `json:"head"`
	Items []CheckoutCommit `json:"items" doc:"The commits, in the order of git log: newest first by the commit date. Up to 500 on a page."`
	More  bool             `json:"more" doc:"More commits follow on another page."`
	Next  string           `json:"next,omitempty" doc:"Give it to git.log as after for the commits that follow. Left out on the last page."`
	Total int              `json:"total" doc:"The commits of all pages."`
}

// Commit is one commit, of a checkout or of GitHub.
type Commit struct {
	SHA         string        `json:"sha" doc:"The full SHA."`
	Subject     string        `json:"subject" doc:"The first paragraph of the message on one line, cut at 1 KiB with an … at the end. It can be \"\"."`
	Author      *CommitAuthor `json:"author,omitempty" doc:"Left out where it is not known, as for the last commit of a repository's default branch."`
	AuthoredAt  time.Time     `json:"authoredAt,omitzero" doc:"Left out for a commit of GitHub, and if the commit has no date that can be read."`
	CommittedAt time.Time     `json:"committedAt,omitzero" doc:"Later than authoredAt if the commit was changed, as by a rebase. Left out if the commit has no date that can be read."`
}

// CommitAuthor is who wrote a commit: the name and the email that git has, and the account that
// GitHub finds by the email.
type CommitAuthor struct {
	Name  string `json:"name,omitempty"`
	Email string `json:"email,omitempty" doc:"Left out for a commit of GitHub."`
	Login string `json:"login,omitempty" doc:"The account on GitHub. Left out for a commit of a checkout, and when the email is that of no account."`
}

// CheckoutCommit is a commit as git has it in a checkout. As a side it is {kind: "ref", ref: sha}.
type CheckoutCommit struct {
	Commit
	ShortSHA string   `json:"shortSha" doc:"As much of sha as names the commit in this repository, for showing."`
	Parents  []string `json:"parents" doc:"Full SHAs, more than one for a merge. Compare with the first to see what the commit changed. Without any, compare with {kind: \"empty\"}."`
	Shallow  bool     `json:"shallow" doc:"The commit has parents that this clone did not download, so parents is empty and what the commit changed is not known."`
	Body     string   `json:"body,omitempty" doc:"With commit: the message after the subject, without blank lines around it. Cut at 64 KiB with an … at the end."`
}

// GitBranchListArgs are git.branch.list's.
type GitBranchListArgs struct {
	Project string `json:"project" doc:"The project's id, as project.list gives it."`
	Query   string `json:"query,omitempty" doc:"Only the branches whose names have this in them, whatever the case."`
	Branch  string `json:"branch,omitempty" doc:"Only this branch, local and of the remotes (origin/<branch>): whether it is there."`
	After   string `json:"after,omitempty" doc:"next of the page before. If the branches are others by now, the error is changed: start again without it."`
	Limit   int    `json:"limit,omitempty" doc:"At most this many branches on a page, up to 2000, the default."`
}

// ProjectRefs is git.branch.list's result: a page of the branches, with what is the same on every
// page.
type ProjectRefs struct {
	DefaultBranch string   `json:"defaultBranch,omitempty" doc:"Such as main. Left out if it is not known."`
	DefaultRef    string   `json:"defaultRef,omitempty" doc:"The same branch as a ref to compare with: origin/main if there is no local main."`
	Items         []GitRef `json:"items" doc:"The branches, local ones first, then those of the remotes, each by name. Up to 2000 on a page."`
	More          bool     `json:"more" doc:"More branches follow on another page."`
	Next          string   `json:"next,omitempty" doc:"Give it to git.branch.list as after for the branches that follow. Left out on the last page."`
	Total         int      `json:"total" doc:"The branches of all pages that match."`
}

// GitRef is one branch.
type GitRef struct {
	Name        string    `json:"name" doc:"Such as main, or origin/main for a remote's. As a side it is {kind: \"ref\", ref: name}."`
	Remote      bool      `json:"remote" doc:"A remote's branch, as of the app's last fetch."`
	CommittedAt time.Time `json:"committedAt,omitzero" doc:"When its last commit was made, to show the most recent first. Each commit moves it: leave it out of select if you only need the names."`
}
