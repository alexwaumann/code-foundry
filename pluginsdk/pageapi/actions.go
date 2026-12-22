package pageapi

import "time"

// Project actions and their runs.
var (
	// ActionList is action.list.
	ActionList = watch[ActionListArgs, ActionListResult]("action.list", AnyPage, "The actions of one project or of all, each with the last time it ran. The runs of now are in action.runs.")
	// ActionGet is action.get.
	ActionGet = watch[ActionTarget, ProjectAction]("action.get", AnyPage, "One action.")
	// ActionLast is action.last.
	ActionLast = watch[ActionLastArgs, OfferedAction]("action.last", AnyPage, "The action that a thread's card in the app offers to run again: the last one the user ran in the thread, or else in its project, or else the project's first.")
	// ActionRuns is action.runs.
	ActionRuns = watch[ActionListArgs, ActionRunsResult]("action.runs", AnyPage, "The runs of one project's actions or of all, newest first, those that ended too. The app forgets them when it restarts, and keeps the newest 50 of a project. What one printed is in action.run.output.")
	// ActionRunGet is action.run.get.
	ActionRunGet = watch[ActionRunTarget, ActionRun]("action.run.get", AnyPage, "One run of an action. Watch it to hear when it ends.")
	// ActionRunOutput is action.run.output.
	ActionRunOutput = watch[ActionRunOutputArgs, ActionRunText]("action.run.output", AnyPage, "What a run in the background printed: whole lines from the end, or further back with before. A watch has them as it prints, at most about ten times a second. A run in a terminal is invalid here: read terminal.text with its terminalId.")
)

// ActionListArgs are action.list's and action.runs's.
type ActionListArgs struct {
	Project string `json:"project,omitempty" doc:"The project's id, as project.list gives it. Every project's if left out."`
}

// ActionListResult is action.list's result.
type ActionListResult struct {
	Items []ProjectAction `json:"items" doc:"By project, then in the order the user gave them."`
}

// ActionTarget names one action.
type ActionTarget struct {
	ID string `json:"id" doc:"The action's id, as action.list gives it."`
}

// ProjectAction is an action: a command line that the user defined for a project.
type ProjectAction struct {
	ID               string           `json:"id"`
	ProjectID        string           `json:"projectId"`
	Name             string           `json:"name"`
	Command          string           `json:"command" doc:"A script for the user's shell, of one line or more."`
	Icon             ActionIcon       `json:"icon"`
	InTerminal       bool             `json:"inTerminal" doc:"It runs in a terminal, and otherwise in the background."`
	OnWorktreeCreate bool             `json:"onWorktreeCreate" doc:"It runs when a new thread gets a worktree of its own."`
	Position         int              `json:"position" doc:"Its place among the project's actions, from 0."`
	CreatedAt        time.Time        `json:"createdAt,omitzero"`
	UpdatedAt        time.Time        `json:"updatedAt,omitzero"`
	LastRun          *ActionRunRecord `json:"lastRun,omitempty" doc:"The last time it was started, by whomever, also before the app restarted. Left out if it never ran."`
}

// ActionIcon is the icon the app shows an action with.
type ActionIcon string

func (ActionIcon) Values() []string {
	return []string{"play", "test", "lint", "configure", "build", "debug"}
}

// ActionRunRecord is what the app remembers of a run when it has restarted.
type ActionRunRecord struct {
	RunID     string           `json:"runId" doc:"action.run.get has the run if it was started since the app was."`
	ActionID  string           `json:"actionId"`
	ProjectID string           `json:"projectId"`
	ThreadID  string           `json:"threadId,omitempty" doc:"Left out for a run that belongs to a worktree."`
	Mode      ActionRunMode    `json:"mode"`
	Trigger   ActionRunTrigger `json:"trigger"`
	StartedAt time.Time        `json:"startedAt,omitzero"`
}

// ActionRunMode is where an action runs.
type ActionRunMode string

func (ActionRunMode) Values() []string { return []string{"terminal", "background"} }

// ActionRunTrigger is what started a run.
type ActionRunTrigger string

func (ActionRunTrigger) Values() []string { return []string{"user", "worktree-create"} }

// ActionLastArgs are action.last's.
type ActionLastArgs struct {
	Project string `json:"project" doc:"The project's id, as project.list gives it."`
	Thread  string `json:"thread,omitempty" doc:"The thread whose card it is, by its id. Without one, only the project counts."`
}

// OfferedAction is action.last's result.
type OfferedAction struct {
	Source  OfferedActionSource `json:"source" doc:"Why it is this one. thread: the user ran it last in the thread. project: nobody ran one there, and the user ran it last in the project. first: the user ran none yet. none: the project has no action."`
	Action  *ProjectAction      `json:"action,omitempty"`
	LastRun *ActionRunRecord    `json:"lastRun,omitempty" doc:"The run that it was chosen for, with source thread or project. The action's own lastRun can be a later one, in another thread."`
}

// OfferedActionSource is why action.last chose its action.
type OfferedActionSource string

func (OfferedActionSource) Values() []string { return []string{"none", "thread", "project", "first"} }

// ActionRunsResult is action.runs's result.
type ActionRunsResult struct {
	Items []ActionRun `json:"items"`
}

// ActionRunTarget names one run.
type ActionRunTarget struct {
	ID string `json:"id" doc:"The run's id, as action.runs gives it."`
}

// ActionRun is one run of an action.
type ActionRun struct {
	ID           string           `json:"id"`
	ActionID     string           `json:"actionId"`
	ActionName   string           `json:"actionName" doc:"As it was when the run started. So is command."`
	Command      string           `json:"command"`
	ProjectID    string           `json:"projectId"`
	ThreadID     string           `json:"threadId,omitempty" doc:"The thread it belongs to. Left out for one that belongs to a worktree."`
	WorktreePath string           `json:"worktreePath" doc:"The checkout it runs in."`
	Mode         ActionRunMode    `json:"mode"`
	TerminalID   string           `json:"terminalId,omitempty" doc:"The terminal it runs in, with mode terminal."`
	State        ActionRunState   `json:"state" doc:"failed: it ended with an exit code other than 0, as one that was stopped does."`
	ExitCode     *int             `json:"exitCode,omitempty" doc:"Once it has ended. 128 and the signal's number for one that a signal ended, and -1 when its terminal was closed before anybody saw it exit."`
	StartedAt    time.Time        `json:"startedAt,omitzero"`
	EndedAt      time.Time        `json:"endedAt,omitzero"`
	Trigger      ActionRunTrigger `json:"trigger"`
	Ports        []int            `json:"ports" doc:"The TCP ports that its processes listen on, while it runs."`
}

// ActionRunState is whether a run goes on, or how it ended.
type ActionRunState string

// The values of ActionRunState.
const (
	ActionRunRunning ActionRunState = "running"
	ActionRunDone    ActionRunState = "done"
	ActionRunFailed  ActionRunState = "failed"
)

func (ActionRunState) Values() []string {
	return []string{string(ActionRunRunning), string(ActionRunDone), string(ActionRunFailed)}
}

// ActionRunOutputArgs are action.run.output's.
type ActionRunOutputArgs struct {
	ActionRunTarget
	Limit  int `json:"limit,omitempty" min:"1" doc:"At most this many bytes. 16384 if left out, 65536 at most."`
	Before int `json:"before,omitempty" min:"1" doc:"before of a part: what was printed before it. Without it you get the newest."`
}

// ActionRunText is action.run.output's result.
type ActionRunText struct {
	Text   string `json:"text" doc:"stdout and stderr together, as printed, with the escape codes for colors if the command writes them to a file. It can be \"\"."`
	Start  int    `json:"start" doc:"Where text begins, in bytes since the run started."`
	End    int    `json:"end" doc:"Where it ends. It moves with everything that the run prints."`
	Before int    `json:"before,omitempty" doc:"The app has output before this: give it as before to read it. Left out when it has none, which is also when start is not 0 and the output before it is gone: the last 64 KiB are kept."`
}
