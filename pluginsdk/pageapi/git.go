package pageapi

import "time"

// Local Git.
var (
	// GitWorktrees is git.worktrees.
	GitWorktrees = watch[GitWorktreesArgs, ProjectWorktrees]("git.worktrees", AnyPage, "A project's checkouts with their branch, changed files and sync state. Reading starts no Git command.")
)

// GitWorktreesArgs are git.worktrees's.
type GitWorktreesArgs struct {
	ProjectID string `json:"projectId" doc:"Any registered project's id, as project.list gives it."`
}

// ProjectWorktrees is git.worktrees's result. A project whose checkouts cannot be listed is
// the error unavailable, so an empty list never stands for a failure.
type ProjectWorktrees struct {
	State         WorktreeListState `json:"state" doc:"not-git: the project's folder is no Git repository, so it has no checkouts. cached: the app just started, and this is what it knew when it last ran. current follows."`
	DefaultBranch string            `json:"defaultBranch,omitempty" doc:"The branch new worktrees start from, such as main."`
	Remotes       []string          `json:"remotes" doc:"The names of the Git remotes. Without any there is nothing to push to or pull from."`
	Worktrees     []Worktree        `json:"worktrees" doc:"The main checkout first, then by path."`
}

// WorktreeListState is how far a project's list of checkouts can be trusted.
type WorktreeListState string

// The values of WorktreeListState.
const (
	WorktreesCurrent WorktreeListState = "current"
	WorktreesCached  WorktreeListState = "cached"
	WorktreesNotGit  WorktreeListState = "not-git"
)

func (WorktreeListState) Values() []string {
	return []string{string(WorktreesCurrent), string(WorktreesCached), string(WorktreesNotGit)}
}

// Worktree is one checkout of a project: its main one or a linked worktree.
type Worktree struct {
	Path    string          `json:"path" doc:"The checkout's folder, absolute and with symlinks resolved. It identifies the checkout."`
	Main    bool            `json:"main" doc:"The repository's main checkout, not a linked worktree."`
	Managed bool            `json:"managed" doc:"Code Foundry made this worktree."`
	Branch  string          `json:"branch,omitempty" doc:"Left out when HEAD is detached. During a rebase, status.operation.branch names the branch."`
	Head    string          `json:"head,omitempty" doc:"The full SHA of the commit checked out. Left out on a branch without a commit."`
	State   WorktreeState   `json:"state" doc:"How far status can be trusted. loading: not read yet. cached: from when the app last ran. stale: reading failed, and status is what was read before. unavailable: reading failed, and there is nothing from before."`
	Error   string          `json:"error,omitempty" doc:"Why reading the status failed, when state is stale or unavailable."`
	ReadAt  time.Time       `json:"readAt,omitzero" doc:"When status was read, if state is cached or stale. A current status is kept up to date and has no time, so a watch is not woken only because it was checked again."`
	Status  *WorktreeStatus `json:"status,omitempty" doc:"Left out when state is loading or unavailable."`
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
)

func (WorktreeState) Values() []string {
	return []string{string(WorktreeLoading), string(WorktreeCached), string(WorktreeCurrent), string(WorktreeStale), string(WorktreeUnavailable)}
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
