package pageapi

import "time"

// Projects and workspaces one at a time, and what the app asks before it makes one. Their lists
// are with the threads.
var (
	// ProjectGet is project.get.
	ProjectGet = watch[ProjectGetArgs, ProjectSummary]("project.get", AnyPage, "One project. A watch of it is not woken by the others.")
	// ProjectInspect is project.inspect.
	ProjectInspect = read[ProjectInspectArgs, InspectedFolder]("project.inspect", AnyPage, "What adding a folder as a project would add: its Git repository, or the folder as it is. For the latter also the repositories directly in it, which the app offers to add as a workspace.")
	// ProjectPublishOwners is project.publish-owners.
	ProjectPublishOwners = read[PublishOwnersArgs, PublishOwners]("project.publish-owners", AnyPage, "The GitHub accounts in which the user can create a repository to publish a project to. It asks GitHub if the app's list is older than 10 minutes.")
	// WorkspaceGet is workspace.get.
	WorkspaceGet = watch[WorkspaceGetArgs, WorkspaceSummary]("workspace.get", AnyPage, "One workspace. A watch of it is not woken by the others.")
)

// ProjectGetArgs are project.get's.
type ProjectGetArgs struct {
	ID string `json:"id" doc:"The project's id, as project.list gives it."`
}

// WorkspaceGetArgs are workspace.get's.
type WorkspaceGetArgs struct {
	ID string `json:"id" doc:"The workspace's id, as workspace.list gives it."`
}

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
	Owners    []PublishOwner `json:"owners" doc:"The user first, then organizations by login."`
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
