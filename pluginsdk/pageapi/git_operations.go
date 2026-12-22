package pageapi

import "time"

// What the app does with Git when the user or an agent asks: fetch, pull, push, and making or
// opening a pull request.
var (
	// GitOperations is git.operations.
	GitOperations = watch[GitOperationsArgs, GitOperationsResult]("git.operations", AnyPage, "The fetches, pulls, pushes and pull requests that the app is busy with, and the last one that ended in each checkout. Not what somebody does with Git elsewhere, and not the app's own fetches in between. Since the app started.")
	// GitOperationGet is git.operation.get.
	GitOperationGet = watch[GitOperationTarget, GitOp]("git.operation.get", AnyPage, "One of them. Watch it to hear how it ended. It is not-found after enough others have ended.")
	// GitOperationOutput is git.operation.output.
	GitOperationOutput = watch[GitOperationTarget, GitOperationLog]("git.operation.output", AnyPage, "The commands that one of them ran and what they printed, while it runs too. What a command prints comes when it ends.")
)

// GitOperationsArgs narrow git.operations.
type GitOperationsArgs struct {
	Project  string `json:"project,omitempty" doc:"Only those of one project, by its id as project.list gives it."`
	Worktree string `json:"worktree,omitempty" doc:"Only those in one checkout, by its path as git.worktrees gives it."`
}

// GitOperationsResult is git.operations's result.
type GitOperationsResult struct {
	Items []GitOp `json:"items" doc:"The ones that run or wait first, in the order they were asked for. Then the last that ended in each checkout, newest first, of at most 100 checkouts."`
}

// GitOperationTarget names one operation.
type GitOperationTarget struct {
	ID string `json:"id" doc:"The operation's id, as git.operations gives it."`
}

// GitOp is one operation and, once it ended, how that went.
type GitOp struct {
	ID           string     `json:"id"`
	Kind         GitOpKind  `json:"kind" doc:"pr-open shows a branch's pull request in the browser."`
	State        GitOpState `json:"state" doc:"queued: it waits for another one in the same checkout."`
	Title        string     `json:"title" doc:"Such as Push my-branch."`
	ProjectID    string     `json:"projectId,omitempty" doc:"Left out for a folder of no project."`
	WorktreePath string     `json:"worktreePath"`
	Branch       string     `json:"branch,omitempty"`
	QueuedAt     time.Time  `json:"queuedAt,omitzero"`
	StartedAt    time.Time  `json:"startedAt,omitzero"`
	EndedAt      time.Time  `json:"endedAt,omitzero"`
	Summary      string     `json:"summary,omitempty" doc:"How it ended, in a line: what was done, or with state failed why it was not."`
	URL          string     `json:"url,omitempty" doc:"The pull request it made or opened."`
}

// GitOpKind is what an operation does.
type GitOpKind string

func (GitOpKind) Values() []string {
	return []string{"fetch", "pull", "push", "pr-create", "pr-open"}
}

// GitOpState is how far an operation is.
type GitOpState string

// The values of GitOpState.
const (
	GitOpQueued  GitOpState = "queued"
	GitOpRunning GitOpState = "running"
	GitOpDone    GitOpState = "done"
	GitOpFailed  GitOpState = "failed"
)

func (GitOpState) Values() []string {
	return []string{string(GitOpQueued), string(GitOpRunning), string(GitOpDone), string(GitOpFailed)}
}

// GitOperationLog is git.operation.output's result.
type GitOperationLog struct {
	Text      string `json:"text" doc:"Each command after a $, then what it printed. It can be \"\"."`
	Truncated bool   `json:"truncated" doc:"Only the last 64 KiB are here."`
}
