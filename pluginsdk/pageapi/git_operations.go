package pageapi

import "time"

// GitOp is an operation of the app with Git: a fetch, a pull or a push, or making or opening a
// pull request, in one checkout. worktree.list has those of each checkout.
type GitOp struct {
	ID           string           `json:"id"`
	Kind         GitOpKind        `json:"kind" doc:"pr-open shows a branch's pull request in the browser."`
	State        GitOpState       `json:"state" doc:"queued: it waits for another one in the same checkout."`
	Title        string           `json:"title" doc:"Such as Push my-branch."`
	ProjectID    string           `json:"projectId,omitempty" doc:"Left out for a folder of no project."`
	WorktreePath string           `json:"worktreePath"`
	Branch       string           `json:"branch,omitempty"`
	QueuedAt     time.Time        `json:"queuedAt,omitzero"`
	StartedAt    time.Time        `json:"startedAt,omitzero"`
	EndedAt      time.Time        `json:"endedAt,omitzero"`
	Summary      string           `json:"summary,omitempty" doc:"How it ended, in a line: what was done, or with state failed why it was not."`
	URL          string           `json:"url,omitempty" doc:"The pull request it made or opened."`
	Output       *GitOperationLog `json:"output,omitempty" doc:"The commands that it ran and what they printed, while it runs too. What a command prints comes when it ends. Only who selects it is woken as it prints."`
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

// GitOperationLog is what an operation printed.
type GitOperationLog struct {
	Text      string `json:"text" doc:"Each command after a $, then what it printed. It can be \"\"."`
	Truncated bool   `json:"truncated" doc:"Only the last 64 KiB are here."`
}
