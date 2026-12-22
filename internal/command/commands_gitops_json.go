package command

import (
	"reflect"
	"time"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/publicvalue"
	"github.com/alexwaumann/code-foundry/internal/store/operation"
)

// GitOperation is the --json of git.fetch, git.pull, git.push, worktree.open.editor,
// worktree.reveal and view.open.url: what ran, once it is done. One that failed is the
// command's error, with its output.
type GitOperation struct {
	ID        string           `json:"id"`
	Kind      GitOperationKind `json:"kind"`
	Title     string           `json:"title" doc:"Such as Push alex/feature."`
	Worktree  string           `json:"worktree,omitempty" doc:"The checkout it ran in. Left out for open-url."`
	ProjectID string           `json:"projectId,omitempty" doc:"The project that has the checkout."`
	Branch    string           `json:"branch,omitempty" doc:"The checkout's branch when it was asked for."`
	StartedAt time.Time        `json:"startedAt,omitzero"`
	EndedAt   time.Time        `json:"endedAt,omitzero"`
	Summary   string           `json:"summary" doc:"What came of it, in a line: pushed alex/feature to origin (new branch)."`
	Output    string           `json:"output,omitempty" doc:"Every command that ran, with what it wrote."`
	Truncated bool             `json:"truncated,omitempty" doc:"output is only the last 64 KiB of it."`
	URL       string           `json:"url,omitempty" doc:"What it opened."`
}

// GitOperationKind is what a Git operation does.
type GitOperationKind string

func (GitOperationKind) Values() []string {
	return []string{"fetch", "pull", "push", "pr-create", "pr-open", "open-editor", "reveal", "open-url"}
}

// gitOperationJSON is the --json of the verbs that print a GitOperation.
var gitOperationJSON = reflect.TypeFor[GitOperation]()

// gitOperation is res, from gitOpResult, with op as the contract has it.
func gitOperation(res Result, err error) (Result, error) {
	op, ok := res.JSON.(*v1.GitOp)
	if err != nil || !ok {
		return res, err
	}
	res.JSON = GitOperation{
		ID: op.GetId(), Kind: GitOperationKind(publicvalue.Of(op.GetKind())), Title: op.GetTitle(),
		Worktree: op.GetWorktreePath(), ProjectID: op.GetProjectId(), Branch: op.GetBranch(),
		StartedAt: timeOf(op.GetStartedAt()), EndedAt: timeOf(op.GetFinishedAt()),
		Summary: op.GetSummary(), Output: op.GetOutput(), Truncated: operation.Truncated(op.GetOutput()), URL: op.GetUrl(),
	}
	return res, nil
}

// PullRequestCreated is pr.create's --json: the push and pull request as a git operation
// (its url is the pull request's), and what linking it to the calling thread did; left out
// when nothing was linked (no thread ran it).
type PullRequestCreated struct {
	GitOperation
	ThreadLink *ThreadLink `json:"threadLink,omitempty"`
}

// OpenedFolder is the --json of workspace.open.editor, workspace.reveal and settings.reveal:
// what the Finder or an editor opened.
type OpenedFolder struct {
	Path string `json:"path"`
	App  string `json:"app,omitempty" doc:"The bundle id of the editor it opened in."`
}
