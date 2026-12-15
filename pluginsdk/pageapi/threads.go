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

	// ThreadRename is thread.rename.
	ThreadRename = action[ThreadRenameArgs, None]("thread.rename", LinkedThread, "Renames the thread.")
	// ThreadPin is thread.pin.
	ThreadPin = action[ThreadPinArgs, None]("thread.pin", LinkedThread, "Pins the thread in the sidebar, or unpins it.")
	// ThreadArchive is thread.archive.
	ThreadArchive = action[OnThread, None]("thread.archive", LinkedThread, "Archives the thread.")

	// ComposerStage is composer.stage.
	ComposerStage = action[ComposerStageArgs, *ComposerStaged]("composer.stage", AnyPage, "Puts text in a thread's composer for the user to read, change and send. It goes on a new line after what they have typed, and is never sent. Only a thread that is on screen takes it, an archived one too. For any other, staged is false and nothing has changed. A thread that is gone is an error.")
)

// ThreadFilter narrows thread.list.
type ThreadFilter struct {
	Archived  bool               `json:"archived,omitempty" doc:"Also the archived ones."`
	Status    ThreadStatusFilter `json:"status,omitempty"`
	State     ThreadStateFilter  `json:"state,omitempty"`
	Project   string             `json:"project,omitempty" doc:"An id, a name or an absolute path inside it."`
	Workspace string             `json:"workspace,omitempty" doc:"An id or a name."`
	Label     string             `json:"label,omitempty" doc:"Labels separated by commas: the threads that have them all."`
	Limit     *int32             `json:"limit,omitempty" doc:"At most this many, the most recently active. 50 if left out."`
}

// ThreadListResult is thread.list's result.
type ThreadListResult struct {
	Threads []ThreadSummary `json:"threads"`
}

// ProjectListResult is project.list's result.
type ProjectListResult struct {
	Projects []ProjectSummary `json:"projects"`
}

// WorkspaceListResult is workspace.list's result.
type WorkspaceListResult struct {
	Workspaces []WorkspaceSummary `json:"workspaces"`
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

// ComposerStageArgs are composer.stage's.
type ComposerStageArgs struct {
	Text   string `json:"text" max:"16384" doc:"Plain text as the user would type it, such as a path with its lines and a quote. Not blank."`
	Thread string `json:"thread,omitempty" doc:"The thread's id. A plugin's page in a thread's tab may leave it out, and it is then the tab's thread. Any other page names one."`
}

// ComposerStaged is composer.stage's result.
type ComposerStaged struct {
	Staged bool   `json:"staged" doc:"The text is in the composer. False when no window of the app shows the thread."`
	Thread string `json:"thread" doc:"The id of the thread whose composer it was for."`
}

// ThreadStatusFilter is a ThreadStatus in the words that thread.list filters by.
type ThreadStatusFilter string

func (ThreadStatusFilter) Values() []string {
	return []string{"busy", "idle", "attention", "error"}
}

// ThreadStateFilter is a ThreadState in the words that thread.list filters by.
type ThreadStateFilter string

func (ThreadStateFilter) Values() []string {
	return []string{"starting", "connected", "closing", "disconnected"}
}

// ThreadStatus is what a thread is doing.
type ThreadStatus string

func (ThreadStatus) Values() []string {
	return prefixed("THREAD_STATUS_", "BUSY", "IDLE", "NEEDS_ATTENTION", "ERROR")
}

// ThreadState is how a thread's Claude session is.
type ThreadState string

func (ThreadState) Values() []string {
	return prefixed("THREAD_STATE_", "STARTING", "CONNECTED", "CLOSING", "DISCONNECTED")
}

// ThreadSummary is a thread: where it works and how it is, and nothing it was told or said.
// The app's thread events have the same fields, so that a page can follow a list it read.
type ThreadSummary struct {
	ID                 string              `json:"id"`
	ProjectID          string              `json:"projectId,omitempty" doc:"The project whose checkout it runs in. Left out for one that runs in its workspace's folder, and for one without a project."`
	ProjectIDs         []string            `json:"projectIds,omitempty" doc:"Every project it works in, projectId among them."`
	WorktreePath       string              `json:"worktreePath,omitempty" doc:"The folder it runs in: its checkout of projectId, or without one its workspace's folder or the home folder. Left out while a new worktree is being made for it."`
	Checkouts          []ThreadCheckout    `json:"checkouts,omitempty" doc:"The checkout it works in of each of its projects, that of projectId among them. One that is not known yet is left out. Threads can share a checkout."`
	Name               string              `json:"name,omitempty"`
	Model              string              `json:"model,omitempty"`
	Effort             string              `json:"effort,omitempty"`
	State              ThreadState         `json:"state,omitempty"`
	Status             ThreadStatus        `json:"status,omitempty"`
	CreatedAt          time.Time           `json:"createdAt,omitzero"`
	LastActivityAt     time.Time           `json:"lastActivityAt,omitzero"`
	StatusReason       string              `json:"statusReason,omitempty"`
	Branch             string              `json:"branch,omitempty" doc:"The branch its worktree was made for."`
	WorkspaceID        string              `json:"workspaceId,omitempty"`
	Pinned             bool                `json:"pinned,omitempty"`
	LinkedPullRequests []LinkedPullRequest `json:"linkedPullRequests,omitempty"`
	StatusChangedAt    time.Time           `json:"statusChangedAt,omitzero"`
	ArchivedAt         time.Time           `json:"archivedAt,omitzero"`
	SnoozedUntil       time.Time           `json:"snoozedUntil,omitzero"`
	CreatedBy          string              `json:"createdBy,omitempty" doc:"The thread that made it."`
	Labels             []string            `json:"labels,omitempty"`
	SavedAt            time.Time           `json:"savedAt,omitzero" doc:"When it was saved for later."`
	CostUSD            float64             `json:"costUsd,omitempty" doc:"What it has used so far, its subagents included, in US dollars at the prices of the Claude API. Usage of a model whose price the app does not know is not in it. Left out when there is nothing it could price."`
	ContextTokens      int                 `json:"contextTokens,omitempty" doc:"How many tokens its conversation had after its last turn. Left out before the first one has ended, also of a conversation that was cleared or started over."`
	ContextWindow      int                 `json:"contextWindow,omitempty" doc:"How many tokens fit in its model's context, so that contextTokens / contextWindow is how full it is. Left out for a model the app does not know."`
}

// ThreadCheckout is a checkout that a thread works in.
type ThreadCheckout struct {
	ProjectID string `json:"projectId"`
	Path      string `json:"path" doc:"Spelled like the path of git.worktrees, so compare the two as they are."`
}

// LinkedPullRequest is a pull request of a thread.
type LinkedPullRequest struct {
	PullRequestTarget
	URL string `json:"url"`
}

// ProjectSummary is a project of project.list, and of the app's project events.
type ProjectSummary struct {
	ID            string `json:"id"`
	Path          string `json:"path"`
	Name          string `json:"name"`
	DefaultBranch string `json:"defaultBranch,omitempty"`
	GithubSlug    string `json:"githubSlug,omitempty" doc:"owner/name, if its origin is on GitHub."`
	Git           bool   `json:"git,omitempty"`
}

// WorkspaceSummary is a workspace of workspace.list, and of the app's workspace events.
type WorkspaceSummary struct {
	ID       string   `json:"id"`
	Name     string   `json:"name"`
	Members  []string `json:"members,omitempty" doc:"Project ids."`
	RootPath string   `json:"rootPath,omitempty"`
}
