package pageapi

import "time"

// Threads, projects and workspaces.
var (
	// ThreadList is thread.list.
	ThreadList = read[ThreadFilter, struct {
		Threads []ThreadSummary `json:"threads,omitempty"`
	}]("thread.list", AnyPage, "The user's threads, all or those a filter matches.")
	// ThreadGet is thread.get.
	ThreadGet = read[OnThread, ThreadSummary]("thread.get", LinkedThread, "One thread.")
	// ProjectList is project.list.
	ProjectList = read[None, struct {
		Projects []ProjectSummary `json:"projects,omitempty"`
	}]("project.list", AnyPage, "The user's projects.")
	// WorkspaceList is workspace.list.
	WorkspaceList = read[None, struct {
		Workspaces []WorkspaceSummary `json:"workspaces,omitempty"`
	}]("workspace.list", AnyPage, "The user's workspaces.")

	_ = action[ThreadRenameArgs, None]("thread.rename", LinkedThread, "Renames the thread.")
	_ = action[ThreadPinArgs, None]("thread.pin", LinkedThread, "Pins the thread in the sidebar, or unpins it.")
	_ = action[OnThread, None]("thread.archive", LinkedThread, "Archives the thread.")
)

// ThreadFilter narrows thread.list.
type ThreadFilter struct {
	Archived  bool           `json:"archived,omitempty"`
	Status    ThreadActivity `json:"status,omitempty"`
	State     ThreadState    `json:"state,omitempty"`
	Project   string         `json:"project,omitempty"`
	Workspace string         `json:"workspace,omitempty"`
	Label     string         `json:"label,omitempty"`
	Limit     int32          `json:"limit,omitempty"`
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

// ThreadSummary has the fields a thread list uses, as EventService writes them.
type ThreadSummary struct {
	ID             string       `json:"id"`
	Name           string       `json:"name,omitempty"`
	Status         ThreadStatus `json:"status,omitempty"`
	Model          string       `json:"model,omitempty"`
	StatusReason   string       `json:"statusReason,omitempty"`
	Branch         string       `json:"branch,omitempty"`
	ProjectID      string       `json:"projectId,omitempty"`
	CreatedAt      time.Time    `json:"createdAt,omitzero"`
	LastActivityAt time.Time    `json:"lastActivityAt,omitzero"`
	ArchivedAt     time.Time    `json:"archivedAt,omitzero"`
	Pinned         bool         `json:"pinned,omitempty"`
}

// ProjectSummary is a project of project.list.
type ProjectSummary struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	Path       string `json:"path"`
	GithubSlug string `json:"githubSlug,omitempty"`
}

// WorkspaceSummary is a workspace of workspace.list.
type WorkspaceSummary struct {
	ID       string   `json:"id"`
	Name     string   `json:"name"`
	Members  []string `json:"members,omitempty" doc:"Project ids."`
	RootPath string   `json:"rootPath,omitempty"`
}
