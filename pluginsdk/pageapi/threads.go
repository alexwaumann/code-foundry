package pageapi

import "time"

// Threads, projects and workspaces.
var (
	// ThreadList is thread.list.
	ThreadList = read[ThreadFilter, ThreadListResult]("thread.list", AnyPage, "The user's threads, all or those a filter matches.")
	// ThreadGet is thread.get.
	ThreadGet = read[OnThread, ThreadSummary]("thread.get", LinkedThread, "One thread.")
	// ProjectList is project.list.
	ProjectList = read[None, ProjectListResult]("project.list", AnyPage, "The user's projects.")
	// WorkspaceList is workspace.list.
	WorkspaceList = read[None, WorkspaceListResult]("workspace.list", AnyPage, "The user's workspaces.")

	_ = action[ThreadRenameArgs, None]("thread.rename", LinkedThread, "Renames the thread.")
	_ = action[ThreadPinArgs, None]("thread.pin", LinkedThread, "Pins the thread in the sidebar, or unpins it.")
	_ = action[OnThread, None]("thread.archive", LinkedThread, "Archives the thread.")
)

// ThreadFilter narrows thread.list.
type ThreadFilter struct {
	Archived  bool           `json:"archived,omitempty" doc:"Also the archived ones."`
	Status    ThreadActivity `json:"status,omitempty"`
	State     ThreadState    `json:"state,omitempty"`
	Project   string         `json:"project,omitempty" doc:"An id, a name or an absolute path inside it."`
	Workspace string         `json:"workspace,omitempty" doc:"An id or a name."`
	Label     string         `json:"label,omitempty" doc:"Labels separated by commas: the threads that have them all."`
	Limit     *int32         `json:"limit,omitempty" doc:"At most this many, the most recently active. 50 if left out."`
}

// ThreadListResult is thread.list's result.
type ThreadListResult struct {
	Threads []ThreadSummary `json:"threads,omitempty" doc:"Left out when there are none."`
}

// ProjectListResult is project.list's result.
type ProjectListResult struct {
	Projects []ProjectSummary `json:"projects,omitempty" doc:"Left out when there are none."`
}

// WorkspaceListResult is workspace.list's result.
type WorkspaceListResult struct {
	Workspaces []WorkspaceSummary `json:"workspaces,omitempty" doc:"Left out when there are none."`
}

// ThreadRenameArgs are thread.rename's.
type ThreadRenameArgs struct {
	Name string `json:"name"`
	OnThread
}

// ThreadPinArgs are thread.pin's.
type ThreadPinArgs struct {
	Pinned bool `json:"pinned"`
	OnThread
}

// ThreadActivity is what a thread is doing, as thread.list filters it.
type ThreadActivity string

func (ThreadActivity) Values() []string { return []string{"busy", "idle", "attention", "error"} }

// ThreadState is how a thread's Claude session is, as thread.list filters it.
type ThreadState string

func (ThreadState) Values() []string {
	return []string{"starting", "connected", "closing", "disconnected"}
}

// ThreadStatus is what a thread is doing.
type ThreadStatus string

func (ThreadStatus) Values() []string {
	return prefixed("THREAD_STATUS_", "BUSY", "IDLE", "NEEDS_ATTENTION", "ERROR")
}

// ThreadSummary is a thread: where it works and how it is, and nothing it was told or said.
// The app's thread events have the same fields, so that a page can follow a list it read.
type ThreadSummary struct {
	ID             string       `json:"id"`
	ProjectID      string       `json:"projectId,omitempty"`
	Name           string       `json:"name,omitempty"`
	Model          string       `json:"model,omitempty"`
	Status         ThreadStatus `json:"status,omitempty"`
	CreatedAt      time.Time    `json:"createdAt,omitzero"`
	LastActivityAt time.Time    `json:"lastActivityAt,omitzero"`
	StatusReason   string       `json:"statusReason,omitempty"`
	Branch         string       `json:"branch,omitempty" doc:"The branch its worktree was made for."`
	Pinned         bool         `json:"pinned,omitempty"`
	ArchivedAt     time.Time    `json:"archivedAt,omitzero"`
}

// ProjectSummary is a project of project.list, and of the app's project events.
type ProjectSummary struct {
	ID         string `json:"id"`
	Path       string `json:"path"`
	Name       string `json:"name"`
	GithubSlug string `json:"githubSlug,omitempty" doc:"owner/name, if its origin is on GitHub."`
}

// WorkspaceSummary is a workspace of workspace.list, and of the app's workspace events.
type WorkspaceSummary struct {
	ID       string   `json:"id"`
	Name     string   `json:"name"`
	Members  []string `json:"members,omitempty" doc:"Project ids."`
	RootPath string   `json:"rootPath,omitempty"`
}
