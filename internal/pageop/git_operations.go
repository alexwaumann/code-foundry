package pageop

import (
	"context"
	"slices"

	"github.com/alexwaumann/code-foundry/internal/store/operation"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.GitOperations, gitOperations{d}) })
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.GitOperationGet, gitOperationGet{d}) })
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.GitOperationOutput, gitOperationOutput{d}) })
}

// gitOperations are the Git operations of the journal, which also has what the app opened in
// an editor, Finder or the browser.
type gitOperations struct{ Deps }

func (gitOperations) Normalize(*pageapi.GitOperationsArgs) error { return nil }

func (p gitOperations) Read(_ context.Context, a pageapi.GitOperationsArgs) (pageapi.GitOperationsResult, error) {
	out := pageapi.GitOperationsResult{Items: []pageapi.GitOp{}}
	if err := p.knownProject(a.Project); err != nil {
		return out, err
	}
	s := p.Operations.Snapshot()
	for _, o := range s.Ops {
		if o.FinishedAt.IsZero() && concerns(o, a) {
			out.Items = append(out.Items, gitOp(o))
		}
	}
	for _, o := range s.Last {
		if concerns(o, a) {
			out.Items = append(out.Items, gitOp(o))
		}
	}
	return out, nil
}

func concerns(o operation.Op, a pageapi.GitOperationsArgs) bool {
	return o.Kind.Git() && (a.Project == "" || a.Project == o.ProjectID) && (a.Worktree == "" || a.Worktree == o.WorktreePath)
}

func (p gitOperations) Changes(a pageapi.GitOperationsArgs) []plugin.Change {
	return append(p.projectGone(a.Project),
		plugin.On(p.Bus, func(e operation.Event) bool { return concerns(e.Op, a) }),
		p.operationForgotten(func(o operation.Op) bool { return concerns(o, a) }),
	)
}

// operationForgotten is a change when an operation that is of them made room for a later one,
// which can be of another project.
func (d Deps) operationForgotten(of func(operation.Op) bool) plugin.Change {
	return plugin.On(d.Bus, func(e operation.Forgotten) bool { return slices.ContainsFunc(e.Ops, of) })
}

// gitOperationGet is one operation.
type gitOperationGet struct{ Deps }

func (gitOperationGet) Normalize(a *pageapi.GitOperationTarget) error {
	return wantID(a.ID, "an operation's")
}

func (p gitOperationGet) Read(_ context.Context, a pageapi.GitOperationTarget) (pageapi.GitOp, error) {
	o, err := p.operation(a.ID)
	if err != nil {
		return pageapi.GitOp{}, err
	}
	return gitOp(o), nil
}

func (p gitOperationGet) Changes(a pageapi.GitOperationTarget) []plugin.Change {
	return []plugin.Change{
		plugin.On(p.Bus, func(e operation.Event) bool { return e.Op.ID == a.ID }),
		p.operationForgotten(func(o operation.Op) bool { return o.ID == a.ID }),
	}
}

// gitOperationOutput is the transcript of one.
type gitOperationOutput struct{ Deps }

func (gitOperationOutput) Normalize(a *pageapi.GitOperationTarget) error {
	return wantID(a.ID, "an operation's")
}

func (p gitOperationOutput) Read(_ context.Context, a pageapi.GitOperationTarget) (pageapi.GitOperationLog, error) {
	o, err := p.operation(a.ID)
	return pageapi.GitOperationLog{Text: o.Output, Truncated: operation.Truncated(o.Output)}, err
}

func (p gitOperationOutput) Changes(a pageapi.GitOperationTarget) []plugin.Change {
	return []plugin.Change{
		plugin.On(p.Bus, func(e operation.OutputChanged) bool { return e.ID == a.ID }),
		plugin.On(p.Bus, func(e operation.Event) bool { return e.Op.ID == a.ID }),
		p.operationForgotten(func(o operation.Op) bool { return o.ID == a.ID }),
	}
}

func (d Deps) operation(id string) (operation.Op, error) {
	s := d.Operations.Snapshot()
	for _, ops := range [][]operation.Op{s.Ops, s.Last} {
		if i := slices.IndexFunc(ops, func(o operation.Op) bool { return o.ID == id && o.Kind.Git() }); i >= 0 {
			return ops[i], nil
		}
	}
	return operation.Op{}, pageapi.Errorf(pageapi.NotFound, "no git operation with the id %q", id)
}

var gitOpStates = map[operation.State]pageapi.GitOpState{
	operation.StateQueued: pageapi.GitOpQueued, operation.StateRunning: pageapi.GitOpRunning,
	operation.StateSucceeded: pageapi.GitOpDone, operation.StateFailed: pageapi.GitOpFailed,
}

func gitOp(o operation.Op) pageapi.GitOp {
	return pageapi.GitOp{
		ID: o.ID, Kind: pageapi.GitOpKind(o.Kind.String()), State: gitOpStates[o.State], Title: o.Title, ProjectID: o.ProjectID,
		WorktreePath: o.WorktreePath, Branch: o.Branch, QueuedAt: utc(o.QueuedAt), StartedAt: utc(o.StartedAt), EndedAt: utc(o.FinishedAt), Summary: o.Summary, URL: o.URL,
	}
}
