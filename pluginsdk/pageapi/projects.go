package pageapi

import "time"

// What the app asks before it makes a project. The lists of projects and workspaces are with the
// threads.
var (
	// ProjectInspect is project.inspect.
	ProjectInspect = read[ProjectInspectArgs, InspectedFolder]("project.inspect", AnyPage, "What adding a folder as a project would add: its Git repository, or the folder as it is. For the latter also the repositories directly in it, which the app offers to add as a workspace.")
	// WorktreeCleanable is worktree.cleanable.
	WorktreeCleanable = read[WorktreeCleanableArgs, CleanableWorktrees]("worktree.cleanable", AnyPage, "The checkouts that worktree.cleanup would remove now, as the app knows them before the fetch that worktree.cleanup runs first, each with why.")
	// ProjectPublishOwners is project.publish-owners.
	ProjectPublishOwners = read[PublishOwnersArgs, PublishOwners]("project.publish-owners", AnyPage, "The GitHub accounts in which the user can create a repository to publish a project to. It asks GitHub if the app's list is older than 10 minutes.")
)

// ProjectInspectArgs are project.inspect's.
type ProjectInspectArgs struct {
	Path string `json:"path" doc:"A folder inside the user's home, absolute or beginning with ~/."`
}

// InspectedFolder is project.inspect's result.
type InspectedFolder struct {
	Path       string             `json:"path" doc:"The folder, absolute and with symlinks resolved."`
	Git        bool               `json:"git" doc:"It is in a Git repository, whose main checkout would be the project."`
	ChildRepos []FolderRepository `json:"childRepos" doc:"The Git repositories directly in the folder, if it is in none itself."`
}

// FolderRepository is a Git repository in an inspected folder.
type FolderRepository struct {
	Path string `json:"path"`
	Name string `json:"name" doc:"Its folder's name."`
}

// PublishOwnersArgs are project.publish-owners's.
type PublishOwnersArgs struct {
	AllowStale bool `json:"allowStale,omitempty" doc:"Take the app's list however old it is, if there is one, and do not wait for GitHub."`
}

// PublishOwners is project.publish-owners's result.
type PublishOwners struct {
	Items     []PublishOwner `json:"items" doc:"The user first, then organizations by login."`
	FetchedAt time.Time      `json:"fetchedAt,omitzero" doc:"When the list was asked of GitHub. It is older than 10 minutes only with allowStale."`
}

// PublishOwner is an account that can hold a new repository.
type PublishOwner struct {
	Login   string           `json:"login"`
	Kind    PublishOwnerKind `json:"kind"`
	Allowed []RepoVisibility `json:"allowed" doc:"What a new repository there may be, the most open first."`
	Known   bool             `json:"known" doc:"False if GitHub did not say what is allowed, as it tells only an organization's owners. allowed then has all three, and one that is not allowed fails when publishing."`
}

// PublishOwnerKind is what an account is.
type PublishOwnerKind string

// The values of PublishOwnerKind.
const (
	OwnerUser         PublishOwnerKind = "user"
	OwnerOrganization PublishOwnerKind = "organization"
)

func (PublishOwnerKind) Values() []string {
	return []string{string(OwnerUser), string(OwnerOrganization)}
}

// RepoVisibility is who can see a repository on GitHub.
type RepoVisibility string

func (RepoVisibility) Values() []string { return []string{"public", "internal", "private"} }

// DeletedBranch is what git.branch.delete deleted.
type DeletedBranch struct {
	Branch       string `json:"branch"`
	Local        bool   `json:"local" doc:"The branch was here, and is deleted."`
	Remote       bool   `json:"remote" doc:"With remote: origin had it, and it is deleted there."`
	Commit       string `json:"commit,omitempty" doc:"The commit the branch was at here, at which the delete's undo makes it again."`
	OriginCommit string `json:"originCommit,omitempty" doc:"The commit origin's branch was at, at which the delete's undo makes it again there. Left out when force went on without reading it."`
}

// RestoredBranch is where git.branch.restore, the way back of git.branch.delete's undo, made a
// deleted branch again.
type RestoredBranch struct {
	Branch string `json:"branch"`
	Local  bool   `json:"local" doc:"The branch is here again."`
	Remote bool   `json:"remote" doc:"The branch is on origin again."`
}

// CleanedWorktrees are the checkouts that worktree.cleanup removed.
type CleanedWorktrees struct {
	ProjectID string            `json:"projectId"`
	Removed   []CleanedWorktree `json:"removed" doc:"In the project's order. Those that stay are not listed."`
}

// CleanupKind is why a cleanup could remove a checkout.
type CleanupKind string

func (CleanupKind) Values() []string { return []string{"merged", "squash-merged", "no-commits"} }

// WorktreeCleanableArgs are worktree.cleanable's.
type WorktreeCleanableArgs struct {
	Project string `json:"project" doc:"The project's id, as project.list gives it."`
}

// CleanableWorktrees are the checkouts that worktree.cleanup would remove.
type CleanableWorktrees struct {
	ProjectID string            `json:"projectId"`
	Items     []CleanedWorktree `json:"items" doc:"In the project's order. Those that stay are not listed."`
}

// CleanedWorktree is a checkout that a cleanup removed, or would.
type CleanedWorktree struct {
	Path   string      `json:"path"`
	Branch string      `json:"branch,omitempty"`
	Base   string      `json:"base,omitempty" doc:"The branch its work is in, such as origin/main. Left out when it is not known."`
	Kind   CleanupKind `json:"kind,omitempty" doc:"merged: its branch is in origin's default branch. squash-merged: a rebased or squash-merged copy of its changes is. no-commits: none since it was made. Left out for another reason, such as an archived thread's checkout."`
	Reason string      `json:"reason" doc:"Why it could go, for people to read."`
}

// ProjectLocated is project.locate's --json: the project at the folder it moved to.
type ProjectLocated struct {
	Project ProjectSummary `json:"project"`
	Left    []LeftWorktree `json:"left" doc:"Its linked worktrees that were not repaired, each with why: missing, locked, or not of the repository in the new folder. Empty when all of them work."`
}

// LeftWorktree is a linked worktree that project.locate left as it was.
type LeftWorktree struct {
	Path string `json:"path"`
	Why  string `json:"why" doc:"For people to read."`
}
