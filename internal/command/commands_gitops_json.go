package command

import (
	"reflect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/publicvalue"
	"github.com/alexwaumann/code-foundry/internal/store/operation"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// gitOperationJSON is the --json of git.fetch, git.pull and git.push: the operation as worktree.list
// has it, once it is done, with what it printed. One that failed is the command's error, with
// its output.
var gitOperationJSON = reflect.TypeFor[pageapi.GitOp]()

var gitOpStates = map[v1.GitOpState]pageapi.GitOpState{
	v1.GitOpState_GIT_OP_STATE_QUEUED: pageapi.GitOpQueued, v1.GitOpState_GIT_OP_STATE_RUNNING: pageapi.GitOpRunning,
	v1.GitOpState_GIT_OP_STATE_SUCCEEDED: pageapi.GitOpDone, v1.GitOpState_GIT_OP_STATE_FAILED: pageapi.GitOpFailed,
}

// gitOperation is res, from gitOpResult, with op as the contract has it.
func gitOperation(res Result, err error) (Result, error) {
	op, ok := res.JSON.(*v1.GitOp)
	if err != nil || !ok {
		return res, err
	}
	res.JSON = pageapi.GitOp{
		ID: op.GetId(), Kind: pageapi.GitOpKind(publicvalue.Of(op.GetKind())), State: gitOpStates[op.GetState()], Title: op.GetTitle(),
		ProjectID: op.GetProjectId(), WorktreePath: op.GetWorktreePath(), Branch: op.GetBranch(),
		QueuedAt: timeOf(op.GetQueuedAt()), StartedAt: timeOf(op.GetStartedAt()), EndedAt: timeOf(op.GetFinishedAt()),
		Summary: op.GetSummary(), URL: op.GetUrl(),
		Output: &pageapi.GitOperationLog{Text: op.GetOutput(), Truncated: operation.Truncated(op.GetOutput())},
	}
	return res, nil
}

// PullRequestCreated is pr.create's --json: the push and pull request as a git operation
// (its url is the pull request's), and what linking it to the calling thread did; left out
// when nothing was linked (no thread ran it).
type PullRequestCreated struct {
	pageapi.GitOp
	ThreadLink *ThreadLink `json:"threadLink,omitempty"`
}
