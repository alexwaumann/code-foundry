package pageapi

import (
	"encoding/json"
	"time"
)

// threadProcess is how long an action takes that waits for a thread's Claude, or for the model
// that names a thread (Takes): a start waits 15 s for Claude's first answer, a request to it 10
// s, a message 30 s, and a name 20 s.
const threadProcess = time.Minute

// Threads, projects and workspaces.
var (
	// ThreadList is thread.list.
	ThreadList = watch[ThreadFilter, ThreadListResult]("thread.list", AnyPage, "The user's threads, all or those a filter matches, the most recently active first, with their reports and what they wait for the user to answer. A watch hears of those threads alone, at most 10 times a second.")
	// ProjectList is project.list.
	ProjectList = watch[ProjectListArgs, ProjectListResult]("project.list", AnyPage, "The user's projects, with their default branch and what GitHub has of their repository. Their checkouts come from worktree.list.")
	// WorkspaceList is workspace.list.
	WorkspaceList = watch[WorkspaceListArgs, WorkspaceListResult]("workspace.list", AnyPage, "The user's workspaces: projects that threads work in together.")

	// ThreadRename is thread.rename.
	ThreadRename = action[ThreadRenameArgs, *ThreadSummary]("thread.rename", LinkedThread, changes("thread.list", "undo.list"), "Renames the thread, or with auto names it again by its overall task.", takes(threadProcess))
	// ThreadPin is thread.pin.
	ThreadPin = action[ThreadPinArgs, None]("thread.pin", LinkedThread, changes("thread.list", "undo.list"), "Pins the thread in the sidebar, or unpins it.")
	// ThreadArchive is thread.archive.
	ThreadArchive = action[ThreadArchiveArgs, *ThreadBatch]("thread.archive", LinkedThread, changes("layout.get", "pr.get", "terminal.list", "thread.list", "thread.read", "undo.list", "worktree.list"), "Archives the thread, or unarchives it. Archiving a thread that works ends its turn, but for one that archives itself, which is archived when its turn ends and is among deferred.")

	// ComposerOpen is composer.open. It is declared here, not from its command (Command.Page):
	// a page's text has a most that the command checks, and noProject is a bool.
	ComposerOpen = navigation[ComposerOpenArgs, NavigationResult]("composer.open", AnyPage, changes("layout.get"), "Opens a new thread's composer in a tab, or shows the space's empty one, with text and files in it for the user to read, change and send. Nothing is sent. Without project, workspace, like or noProject the composer starts from what it did.")

	// ComposerStage is composer.stage.
	ComposerStage = action[ComposerStageArgs, *ComposerStaged]("composer.stage", AnyPage, changes(), "Puts text, a quote of a file's lines or files in a thread's composer for the user to read, change and send. It goes on a new line after what they have typed, and is never sent. A thread that is not on screen gets it when it is next shown, an archived one too. A thread that is gone is an error, and so is Ember's chat.")
)

// ThreadFilter narrows thread.list. A thread has to match all that is given.
type ThreadFilter struct {
	Thread        []string     `json:"thread,omitempty" doc:"Only the threads with these ids. Archived ones, removed ones, the app's own agents and those a plugin keeps for itself are then among them, which the list leaves out otherwise. One that the app does not know is an error."`
	All           bool         `json:"all,omitempty" doc:"Every thread: the archived ones, the removed ones, the app's own agents and those plugins keep for themselves too. The other arguments still choose among them."`
	Archived      Inclusion    `json:"archived,omitempty" doc:"Archived threads are left out otherwise."`
	Removed       Inclusion    `json:"removed,omitempty" doc:"The threads removed in the last 24 hours, after the others, the latest first. They are left out otherwise. Those from before the app last started are forgotten."`
	Report        ReportFilter `json:"report,omitempty" doc:"Only threads whose last report has this status, none for those without one. any: every thread, as without it."`
	Snoozed       *bool        `json:"snoozed,omitempty" doc:"true: only those that are snoozed or saved for later. false: only the others."`
	Pinned        *bool        `json:"pinned,omitempty" doc:"true: only the pinned ones. false: only the others."`
	Status        ThreadStatus `json:"status,omitempty"`
	State         ThreadState  `json:"state,omitempty"`
	Project       string       `json:"project,omitempty" doc:"An id, a name or an absolute path inside it."`
	Workspace     string       `json:"workspace,omitempty" doc:"An id or a name."`
	Labels        []string     `json:"labels,omitempty" doc:"Only the threads that have all of these."`
	Sidebar       *bool        `json:"sidebar,omitempty" doc:"true: only those the app's sidebar can list, so not one that another thread made, for as long as that other thread is there. false: only the others."`
	Needs         *bool        `json:"needs,omitempty" doc:"true: only those that need the user (needs is there). false: only the others."`
	CreatedBy     string       `json:"createdBy,omitempty" doc:"Only those that the thread with this id made. user: only those that no thread made."`
	DescendantsOf string       `json:"descendantsOf,omitempty" doc:"Only the thread with this id and those below it: the ones it made, the ones these made, and so on. They then come as a tree, each before those it made, with depths beside them."`
	Plugin        string       `json:"plugin,omitempty" doc:"Only the threads that the plugin of this name keeps for itself, or those of every plugin for *."`
	Resident      Inclusion    `json:"resident,omitempty" doc:"The app's own agents, such as Ember, are left out otherwise."`
	Limit         *int32       `json:"limit,omitempty" doc:"At most this many, the most recently active. 50 if left out."`
}

// ThreadListResult is thread.list's result.
type ThreadListResult struct {
	Items   []ThreadSummary  `json:"items"`
	More    bool             `json:"more" doc:"There are more than the limit let in."`
	Total   int32            `json:"total" doc:"How many there are without the limit."`
	Depths  []int32          `json:"depths" doc:"With descendantsOf: how far below that thread each of items is, in the same order. 0 is the thread itself. Empty without descendantsOf."`
	Pending []PendingRequest `json:"pending" doc:"What the threads of items wait for the user to answer: permissions, questions and plans, the oldest first. The command thread.respond answers one."`
}

// ReportFilter is the report that thread.list asks for: a status of one, none, or any.
type ReportFilter string

func (ReportFilter) Values() []string {
	return []string{"done", "blocked", "failed", "progress", "finished", "none", "any"}
}

// ProjectListArgs are project.list's.
type ProjectListArgs struct {
	Project string `json:"project,omitempty" doc:"Only this project, by its id. One that is not there is not-found. A watch of it is not woken by the others."`
}

// ProjectListResult is project.list's result.
type ProjectListResult struct {
	Items []ProjectListItem `json:"items" doc:"In the order the user added them."`
}

// ProjectListItem is a project, and what the app knows of its repository on GitHub.
type ProjectListItem struct {
	ProjectSummary
	Activity *RepositoryActivity `json:"activity,omitempty" doc:"The checks of the repository's default branch, and what the user did in it lately. Left out for a project that is not on GitHub, and while the app cannot tell. GitHub is polled for it anyway: only who selects it is woken by the polls."`
}

// WorkspaceListArgs are workspace.list's.
type WorkspaceListArgs struct {
	Workspace string `json:"workspace,omitempty" doc:"Only this workspace, by its id. One that is not there is not-found. A watch of it is not woken by the others."`
}

// WorkspaceListResult is workspace.list's result.
type WorkspaceListResult struct {
	Items []WorkspaceSummary `json:"items"`
}

// ThreadRenameArgs are thread.rename's.
type ThreadRenameArgs struct {
	Name string `json:"name,omitempty" doc:"The new name, which turns off automatic naming. Required without auto."`
	Auto bool   `json:"auto,omitempty" doc:"Name it again by its overall task, from its first message and latest turns, instead."`
	OnThread
}

// ThreadPinArgs are thread.pin's.
type ThreadPinArgs struct {
	Pinned *bool `json:"pinned,omitempty" doc:"false: unpin it. true if left out."`
	OnThread
}

// ThreadArchiveArgs are thread.archive's.
type ThreadArchiveArgs struct {
	Archived *bool `json:"archived,omitempty" doc:"false: unarchive it. true if left out."`
	OnThread
}

// ThreadBatch is what an action on threads did to each of them.
type ThreadBatch struct {
	Done     []string        `json:"done" doc:"The threads it was done to."`
	Failed   []ThreadFailure `json:"failed" doc:"Those it could not be done to, with why."`
	Deferred []string        `json:"deferred" doc:"Those of done that a thread asked of itself in a turn: they are archived when the turn ends."`
}

// ThreadFailure is a thread that an action could not be done to.
type ThreadFailure struct {
	ID    string `json:"id"`
	Error string `json:"error"`
}

// ComposerOpenArgs are composer.open's.
type ComposerOpenArgs struct {
	Project     string   `json:"project,omitempty" doc:"The project the thread starts in: its id or its name, as project.list gives them."`
	Workspace   string   `json:"workspace,omitempty" doc:"The workspace the thread starts in: its id or its name, as workspace.list gives them."`
	Like        string   `json:"like,omitempty" doc:"The id of a thread that the new one starts like."`
	NoProject   bool     `json:"noProject,omitempty" doc:"The thread starts in no project, in the user's home folder. Not with project, workspace or like."`
	Worktree    string   `json:"worktree,omitempty" doc:"The checkout the thread starts in, by its path as worktree.list gives it. It names the project, and with project has to be that project's; one that is gone is refused. Not with workspace, like or noProject. It is picked as the checkout's New thread here picks it, except that a pick the user made in that composer stays unless they clicked in the page for this one."`
	Primary     string   `json:"primary,omitempty" doc:"With workspace: where the thread starts, a project of the workspace by its id or its name, or workspace for the workspace's folder. It is picked in the composer, where the user can change it."`
	Text        string   `json:"text,omitempty" max:"16384" doc:"Words as the user would type them."`
	Attachments []string `json:"attachments,omitempty" doc:"Images and PDFs by their absolute paths, at most 10. Each is read as file.read reads it for the page: keys and Code Foundry's own data are refused."`
	Focus       *bool    `json:"focus,omitempty" doc:"false: open its tab and leave the user where they are. If left out, they are taken there if they clicked."`
}

// ComposerStageArgs are composer.stage's. It needs text, a quote or attachments.
type ComposerStageArgs struct {
	Text        string         `json:"text,omitempty" max:"16384" doc:"Words as the user would type them. They go after the quote."`
	Quote       *ComposerQuote `json:"quote,omitempty" doc:"Lines of a file, quoted as the app's file viewers quote them: the file and its lines, then each line after \"> \"."`
	Attachments []string       `json:"attachments,omitempty" doc:"Images and PDFs by their absolute paths, at most 10. Each is read as file.read reads it for the page: keys and Code Foundry's own data are refused."`
	Thread      string         `json:"thread,omitempty" doc:"The thread's id. A plugin's page in a thread's tab may leave it out, and it is then the tab's thread. Any other page names one."`
}

// ComposerQuote is the quote of composer.stage.
type ComposerQuote struct {
	Text  string `json:"text,omitempty" doc:"The quoted lines, at most 16384 characters. Left out, the file and its lines are named and not quoted."`
	File  string `json:"file" doc:"The file they are from, as the user knows it: a path in the project. One line of at most 1024 characters."`
	Lines string `json:"lines,omitempty" doc:"One line, as 12, or the first and the last, as 12-18."`
}

// ComposerStaged is composer.stage's result.
type ComposerStaged struct {
	Shown    bool   `json:"shown" doc:"A window shows the thread, and its composer has it now. False: the app keeps it until the thread is shown, and a restart of the app drops it."`
	ThreadID string `json:"threadId" doc:"The thread whose composer it is for."`
}

// Inclusion asks a list for what it leaves out when it is not asked. include: those too. only:
// those and no others.
type Inclusion string

func (Inclusion) Values() []string { return []string{"include", "only"} }

// ThreadStatus is what a thread is doing.
type ThreadStatus string

func (ThreadStatus) Values() []string {
	return []string{"busy", "idle", "attention", "error"}
}

// ThreadNeed is what a thread needs the user for. permission, question and request wait for
// their answer. done is a turn that they have not seen, failed one that ended in an error of
// Claude's API, woke a snooze that ended, budget a turn stopped at the thread's budget, other
// anything else to look at, such as wakes that are being dropped.
type ThreadNeed string

func (ThreadNeed) Values() []string {
	return []string{"permission", "question", "request", "done", "failed", "woke", "budget", "other"}
}

// ThreadState is how a thread's Claude session is.
type ThreadState string

func (ThreadState) Values() []string {
	return []string{"starting", "connected", "closing", "disconnected"}
}

// DisconnectReason is why a thread has no Claude process. idle: the app stopped it to save
// memory. reseed: it was started over.
type DisconnectReason string

func (DisconnectReason) Values() []string {
	return []string{"idle", "closed", "exited", "crashed", "daemon-stopped", "daemon-restarted", "spawn-failed", "setup-failed", "setup-cancelled", "reseed"}
}

// PermissionMode is what a thread may do without asking.
type PermissionMode string

func (PermissionMode) Values() []string {
	return []string{"supervised", "accept-edits", "auto"}
}

// ThreadSummary is everything the app knows about a thread but for what was said in it, which
// is thread.read, and lists that grow with its work: thread.agents and usage.get. A field
// without a value is left out. Of a removed thread only id, name, removedAt, createdByThreadId,
// labels, projectId, report, costUsd, unpriced and budgetUsd are kept. The app's thread events have the same fields, so that a
// page can follow a list it read.
type ThreadSummary struct {
	ID                 string              `json:"id"`
	ProjectID          string              `json:"projectId,omitempty" doc:"The project whose checkout it runs in. Left out for one that runs in its workspace's folder, and for one without a project."`
	ProjectIDs         []string            `json:"projectIds" doc:"Every project it works in, projectId among them."`
	WorktreePath       string              `json:"worktreePath,omitempty" doc:"The folder it runs in: its checkout of projectId, or without one its workspace's folder or the home folder. Left out while a new worktree is being made for it."`
	Checkouts          []ThreadCheckout    `json:"checkouts" doc:"The checkout it works in of each of its projects, that of projectId among them. One that is not known yet is left out. Threads can share a checkout."`
	Name               string              `json:"name,omitempty"`
	AutoNamed          bool                `json:"autoNamed,omitempty" doc:"The app chose the name."`
	NameProvisional    bool                `json:"nameProvisional,omitempty" doc:"The name is the start of the first message until the app has a better one."`
	Naming             bool                `json:"naming,omitempty" doc:"The app is looking for a name now."`
	Model              string              `json:"model,omitempty"`
	Effort             string              `json:"effort,omitempty"`
	EffortPending      bool                `json:"effortPending,omitempty" doc:"effort was changed, and applies once the running turn ends."`
	PermissionMode     PermissionMode      `json:"permissionMode,omitempty" doc:"What it may do without asking."`
	State              ThreadState         `json:"state,omitempty"`
	Status             ThreadStatus        `json:"status,omitempty"`
	Needs              ThreadNeed          `json:"needs,omitempty" doc:"What it needs the user for, as every part of the app counts it. Left out when nothing, and also when its conversation is gone, when it is archived, and when it is snoozed or saved for later unless it waits for an answer. A thread that another thread made has its own: the app's sidebar leaves it out while that other thread is there, and shows its asks on the thread above it."`
	NeedsAnswer        bool                `json:"needsAnswer,omitempty" doc:"needs waits for the user's answer: a permission, a question or a request. The sidebar's Needs you lists these; the Dock's badge counts every need."`
	CreatedAt          time.Time           `json:"createdAt,omitzero"`
	LastActivityAt     time.Time           `json:"lastActivityAt,omitzero"`
	StatusReason       string              `json:"statusReason,omitempty"`
	BusyTool           string              `json:"busyTool,omitempty" doc:"The tool that runs now and what it works on, such as Edit src/main.go. Moves with every tool call."`
	BusyUnderPassUp    bool                `json:"busyUnderPassUp,omitempty" doc:"It works on although its status is a question: that of a thread it made, which it passed on to the user."`
	TurnStartedAt      time.Time           `json:"turnStartedAt,omitzero" doc:"When its last turn began."`
	Retry              *ThreadRetry        `json:"retry,omitempty" doc:"Claude waits to repeat a request that failed."`
	Branch             string              `json:"branch,omitempty" doc:"The branch its worktree was made for."`
	BaseRef            string              `json:"baseRef,omitempty" doc:"What that branch was made from."`
	CreatedWorktree    bool                `json:"createdWorktree,omitempty" doc:"It works in worktrees that were made for it, not in the projects' own checkouts."`
	WorkspaceID        string              `json:"workspaceId,omitempty"`
	PendingWorktree    string              `json:"pendingWorktreePath,omitempty" doc:"The checkout it moves to once it is idle."`
	PendingMove        *ThreadMove         `json:"pendingMove,omitempty" doc:"It is being moved into a project or a workspace now."`
	Setup              *ThreadSetup        `json:"setup,omitempty" doc:"How it was set up, from its first message until Claude started. It stays when that is done."`
	Pinned             bool                `json:"pinned,omitempty"`
	LinkedPullRequests []LinkedPullRequest `json:"linkedPullRequests"`
	StatusChangedAt    time.Time           `json:"statusChangedAt,omitzero"`
	ArchivedAt         time.Time           `json:"archivedAt,omitzero"`
	SnoozedUntil       time.Time           `json:"snoozedUntil,omitzero"`
	CreatedBy          string              `json:"createdByThreadId,omitempty" doc:"The thread that made it."`
	CreatedByName      string              `json:"createdByName,omitempty" doc:"What that thread was called then."`
	Brief              string              `json:"brief,omitempty" doc:"What that thread made it for."`
	ParentID           string              `json:"parentId,omitempty" doc:"The thread whose conversation it continues a copy of."`
	Labels             []string            `json:"labels"`
	Report             *ThreadReport       `json:"report,omitempty" doc:"What it last reported about its task."`
	SavedAt            time.Time           `json:"savedAt,omitzero" doc:"When it was saved for later."`
	AutoSavedAfter     int                 `json:"autoSavedAfterSeconds,omitempty" doc:"The app saved it for later by itself, after this many seconds without activity."`
	SnoozeEvent        *ThreadSnoozeEvent  `json:"snoozeEvent,omitempty" doc:"It is snoozed until this happens, and savedAt is there too."`
	SnoozeEndedBy      string              `json:"snoozeEndedBy,omitempty" doc:"What ended its last snooze until an event, in words."`
	Background         *ThreadBackground   `json:"background,omitempty" doc:"What it started that goes on after its turn. Left out when there is nothing."`
	AgentsRunning      int32               `json:"agentsRunning,omitempty" doc:"How many of its subagents run, those in the background and those that a subagent started too. thread.agents has them."`
	CostUSD            float64             `json:"costUsd,omitempty" doc:"What it has used so far, its subagents included, in US dollars at the prices of the Claude API. Usage of a model whose price the app does not know is not in it. Left out when there is nothing it could price."`
	Unpriced           bool                `json:"unpriced,omitempty" doc:"It also used a model whose price the app does not know, so costUsd is too low."`
	BudgetUSD          float64             `json:"budgetUsd,omitempty" doc:"The app stops its turn when costUsd reaches this."`
	UsageTotal         *ThreadTokens       `json:"usageTotal,omitempty" doc:"The tokens it has used so far, its subagents included. usage.get has them by model and day."`
	ContextTokens      int                 `json:"contextTokens,omitempty" doc:"How many tokens its conversation had after its last turn. Left out before the first one has ended, also of a conversation that was cleared or started over."`
	ContextWindow      int                 `json:"contextWindow,omitempty" doc:"How many tokens fit in its model's context, so that contextTokens / contextWindow is how full it is. Left out for a model the app does not know."`
	CacheExpiresAt     time.Time           `json:"cacheExpiresAt,omitzero" doc:"When Claude's cache of the conversation ends. The next message then costs contextRereadUsd more."`
	ContextRereadUSD   float64             `json:"contextRereadUsd,omitempty" doc:"What it costs to read the conversation again without the cache."`
	ClaudeSessionID    string              `json:"claudeSessionId,omitempty" doc:"Claude Code's own id of the conversation."`
	Epoch              int32               `json:"epoch,omitempty" doc:"1, and one more each time it started over with an empty conversation (Ember's thread does)."`
	ReseedPending      bool                `json:"reseedPending,omitempty" doc:"It is started over once the running turn ends."`
	TranscriptMissing  bool                `json:"transcriptMissing,omitempty" doc:"Claude Code deleted the conversation, so it cannot go on with it."`
	ExitCode           int32               `json:"exitCode,omitempty" doc:"What its last process exited with, if that is not 0."`
	DisconnectReason   DisconnectReason    `json:"disconnectReason,omitempty" doc:"Why it has no process now. The next message starts one."`
	Error              string              `json:"error,omitempty" doc:"What last went wrong with it, such as a start, a setup or a move that failed."`
	PluginEnvStale     bool                `json:"pluginEnvStale,omitempty" doc:"What plugins add to its environment changed since it started. A restart applies it."`
	PluginEnvChange    string              `json:"pluginEnvChange,omitempty" doc:"What changed, with the names of variables and never their values."`
	Plugin             string              `json:"plugin,omitempty" doc:"The plugin that keeps the thread for itself. The app does not list such a thread."`
	ResidentName       string              `json:"residentName,omitempty" doc:"The name of one of the app's own agents, such as ember. Left out for any other thread."`
	RemovedAt          time.Time           `json:"removedAt,omitzero" doc:"It was removed, and the app keeps only a few fields of it for a day."`
}

// ThreadCheckout is a checkout that a thread works in.
type ThreadCheckout struct {
	ProjectID string `json:"projectId"`
	Path      string `json:"path" doc:"Spelled like the path of worktree.list, so compare the two as they are."`
}

// LinkedPullRequest is a pull request of a thread.
type LinkedPullRequest struct {
	PullRequestTarget
	URL           string                `json:"url"`
	LinkedAt      time.Time             `json:"linkedAt,omitzero"`
	Role          LinkedPullRequestRole `json:"role,omitempty" doc:"The thread was given the pull request to review. Left out for one it works on or mentioned."`
	ReviewHeadSHA string                `json:"reviewHeadSha,omitempty" doc:"The commit it was last given to review."`
	ReviewedAt    time.Time             `json:"reviewedAt,omitzero" doc:"When it was last given it."`
}

// LinkedPullRequestRole is what a pull request is to a thread.
type LinkedPullRequestRole string

func (LinkedPullRequestRole) Values() []string {
	return []string{"review"}
}

// ThreadRetry is a failed request that Claude is about to repeat.
type ThreadRetry struct {
	Attempt     int32     `json:"attempt" doc:"From 1 to maxRetries."`
	MaxRetries  int32     `json:"maxRetries"`
	RetryAt     time.Time `json:"retryAt,omitzero"`
	ErrorStatus int32     `json:"errorStatus,omitempty" doc:"The HTTP status. Left out when there was no answer."`
	Error       string    `json:"error,omitempty" doc:"What sort of error, such as rate_limit or overloaded."`
}

// ThreadMove is where a thread is being moved.
type ThreadMove struct {
	ProjectID    string `json:"projectId,omitempty"`
	WorkspaceID  string `json:"workspaceId,omitempty"`
	WorktreePath string `json:"worktreePath,omitempty" doc:"Left out until the checkout is there, and so is branch."`
	Branch       string `json:"branch,omitempty"`
}

// ThreadSetup is what was done between a thread's first message and the start of Claude.
type ThreadSetup struct {
	Phase      ThreadSetupPhase  `json:"phase"`
	StartedAt  time.Time         `json:"startedAt,omitzero"`
	EndedAt    time.Time         `json:"endedAt,omitzero"`
	Steps      []ThreadSetupStep `json:"steps" doc:"All of them from the start, in order."`
	Error      string            `json:"error,omitempty" doc:"Why it failed."`
	Background bool              `json:"background,omitempty" doc:"Nobody waits for it, so it takes messages meanwhile and can be cancelled."`
}

// ThreadSetupStep is one step of a thread's setup.
type ThreadSetupStep struct {
	Kind           ThreadSetupStepKind  `json:"kind" doc:"name names the branch, fetch gets what it starts from, worktree makes a checkout and start starts Claude."`
	State          ThreadSetupStepState `json:"state" doc:"warning: it failed, and the setup went on without it."`
	ProjectID      string               `json:"projectId,omitempty"`
	ProjectName    string               `json:"projectName,omitempty"`
	Ref            string               `json:"ref,omitempty" doc:"What is fetched, or what the worktree starts from."`
	RefCommittedAt time.Time            `json:"refCommittedAt,omitzero" doc:"The date of the newest commit in the local copy of ref, which was used because fetching failed."`
	Branch         string               `json:"branch,omitempty"`
	Existing       bool                 `json:"existing,omitempty" doc:"The branch was there already."`
	StartedAt      time.Time            `json:"startedAt,omitzero"`
	EndedAt        time.Time            `json:"endedAt,omitzero"`
	Warning        string               `json:"warning,omitempty"`
	Error          string               `json:"error,omitempty"`
}

// ThreadSetupPhase is how far a thread's setup is.
type ThreadSetupPhase string

func (ThreadSetupPhase) Values() []string {
	return []string{"running", "done", "failed", "cancelled"}
}

// ThreadSetupStepKind is what a step of a thread's setup does.
type ThreadSetupStepKind string

func (ThreadSetupStepKind) Values() []string {
	return []string{"name", "fetch", "worktree", "start"}
}

// ThreadSetupStepState is how a step of a thread's setup went.
type ThreadSetupStepState string

func (ThreadSetupStepState) Values() []string {
	return []string{"pending", "running", "done", "warning", "failed"}
}

// ThreadReport is what a thread says about its task, for the one that made it.
type ThreadReport struct {
	Status    ThreadReportStatus `json:"status" doc:"finished is the app's own: its turn ended without a report, and summary is the start of its last message."`
	Summary   string             `json:"summary,omitempty"`
	Data      json.RawMessage    `json:"data,omitempty" doc:"What else it reported, a JSON object of up to 16 KiB. Select the other fields when you do not read it."`
	CreatedAt time.Time          `json:"createdAt,omitzero"`
	Stale     bool               `json:"stale,omitempty" doc:"It is about an earlier turn."`
}

// ThreadReportStatus is how a thread's task went, in its own words.
type ThreadReportStatus string

func (ThreadReportStatus) Values() []string {
	return []string{"done", "blocked", "failed", "progress", "finished"}
}

// ThreadSnoozeEvent is what a thread is snoozed until.
type ThreadSnoozeEvent struct {
	Target     WaitTarget                  `json:"target" doc:"A pull request or a plugin's event."`
	Condition  ThreadSubscriptionCondition `json:"condition,omitempty" doc:"What happens to the pull request. fired for a plugin's event."`
	Args       []NameValue                 `json:"args" doc:"What the plugin's event was asked for with."`
	Title      string                      `json:"title,omitempty"`
	PluginName string                      `json:"pluginName,omitempty"`
	Label      string                      `json:"label,omitempty" doc:"A few words, such as #812 checks."`
	WaitingFor string                      `json:"waitingFor,omitempty" doc:"The end of a sentence that starts with Snoozed until."`
	SnoozedAt  time.Time                   `json:"snoozedAt,omitzero"`
}

// NameValue is one entry of a list of names with their values.
type NameValue struct {
	Name  string `json:"name"`
	Value string `json:"value" doc:"Can be \"\"."`
}

// ThreadBackground is what a thread started that its turns do not wait for.
type ThreadBackground struct {
	AgentCount  int32             `json:"agentCount" doc:"How many subagents run in the background."`
	ShellCount  int32             `json:"shellCount" doc:"How many shells run in the background."`
	Shells      []BackgroundShell `json:"shells" doc:"The shells, oldest first."`
	WakePending bool              `json:"wakePending,omitempty" doc:"One of them ended, and Claude is about to say so."`
}

// BackgroundShell is a command that a thread runs in the background.
type BackgroundShell struct {
	TaskID      string    `json:"taskId"`
	Description string    `json:"description,omitempty"`
	Command     string    `json:"command,omitempty" doc:"As Claude wrote it in its tool call."`
	StartedAt   time.Time `json:"startedAt,omitzero"`
	Ports       []int32   `json:"ports" doc:"The local TCP ports it listens on."`
}

// ThreadTokens is how many tokens were used.
type ThreadTokens struct {
	Requests   int `json:"requests,omitempty" doc:"How many requests to the model. Left out where they are not counted."`
	Input      int `json:"input" doc:"Tokens that were neither read from the cache nor written to it."`
	Output     int `json:"output" doc:"Thinking is among them."`
	CacheRead  int `json:"cacheRead"`
	CacheWrite int `json:"cacheWrite"`
}

// ProjectSummary is a project, as project.list and the app's project events have it.
type ProjectSummary struct {
	ID             string    `json:"id"`
	Path           string    `json:"path" doc:"Its folder: of a Git repository the main checkout."`
	Name           string    `json:"name"`
	DefaultBranch  string    `json:"defaultBranch,omitempty"`
	Repo           string    `json:"repo,omitempty" doc:"owner/name, if its origin is on GitHub."`
	Remotes        []string  `json:"remotes" doc:"The names of its Git remotes. Without any there is nothing to push to or pull from."`
	Git            bool      `json:"git,omitempty"`
	RegisteredAt   time.Time `json:"registeredAt,omitzero" doc:"When it was added to the app."`
	Error          string    `json:"error,omitempty" doc:"Why its folder cannot be read, such as that it was moved. The project stays, and worktree.list is unavailable for it until the folder is back."`
	FolderGone     bool      `json:"folderGone,omitempty" doc:"Its folder is not there: the user moved or deleted it, and error says so too. project.locate points the project at where it went. Left out when the folder cannot be read for another reason, such as Git failing in it."`
	OriginPath     string    `json:"originPath,omitempty" doc:"The path in its origin's address, such as owner/name.git, without the host and any credentials. An origin on this Mac has its whole path."`
	IncludeIgnored []string  `json:"includeIgnored" doc:"Patterns, as in a .gitignore, of ignored files that searches of this project include. Those of the setting files.include_ignored come on top."`
}

// ProjectAdded is what project.add did. With a path or a repo it is the project, as project.list
// has it. With ask it is what the user added in the Add Project dialog: the project's fields, or
// workspace, when they added a folder of repositories as a workspace.
type ProjectAdded struct {
	*ProjectSummary
	Workspace *WorkspaceSummary `json:"workspace,omitempty" doc:"The workspace that the user added in the Add Project dialog, from a folder of repositories, as workspace.list has it. Its projects are in project.list."`
}

// WorkspaceSummary is a workspace, as workspace.list and the app's workspace events have it.
type WorkspaceSummary struct {
	ID             string    `json:"id"`
	Name           string    `json:"name"`
	ProjectIDs     []string  `json:"projectIds"`
	RootPath       string    `json:"rootPath,omitempty" doc:"The user's own folder that it was made from, if it was."`
	RootMissing    bool      `json:"rootMissing,omitempty" doc:"That folder is not there now: it was moved or renamed."`
	CreatedAt      time.Time `json:"createdAt,omitzero"`
	DefaultPrimary string    `json:"defaultPrimary,omitempty" doc:"Where its new threads start: a project's id, or workspace for its own folder, which is rootPath, or managedDir without one."`
	ManagedDir     string    `json:"managedDir,omitempty" doc:"The folder that the app keeps for it."`
	Instructions   string    `json:"instructions,omitempty" doc:"The path of its CLAUDE.md or AGENTS.md, if it has one."`
	Skills         []string  `json:"skills" doc:"The names of the skills in its folder."`
}
