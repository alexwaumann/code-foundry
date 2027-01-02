package api

import (
	"context"
	"errors"

	"connectrpc.com/connect"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
)

// Removal forgets a project with what project.remove's undo needs: a part for each thing it
// takes, and the worktrees held back until the undo ends. The daemon's projectRemoval is one:
// it also has the other stores let go of the project (its actions and runs, its places in
// workspaces), so that the reply shows them without it. They also follow the project store's
// event, which covers a project gone any other way.
type Removal interface {
	Plan(ctx context.Context, id string) (command.ProjectRemoval, error)
	Remove(ctx context.Context, id string) error
	// Delete is project.delete's: a removal that also takes the folder New Project made, kept
	// until the undo ends; untouched only while it holds nothing but what New Project made.
	Delete(ctx context.Context, id string, untouched bool) error
	Stands(ctx context.Context, p undo.Part) (undo.Where, string)
	Restore(ctx context.Context, p undo.Part) error
	Finish(ctx context.Context, p undo.Part)
}

// WithRemoval sets what Unregister forgets a project with.
func (h *Project) WithRemoval(r Removal) *Project {
	h.removal = r
	return h
}

var errNoRemoval = connect.NewError(connect.CodeUnimplemented, errors.New("a project's removal is not recorded here"))

// RemovalPlan implements command.ProjectRemovals.
func (h *Project) RemovalPlan(ctx context.Context, id string) (command.ProjectRemoval, error) {
	if h.removal == nil {
		return command.ProjectRemoval{}, errNoRemoval
	}
	p, err := h.removal.Plan(ctx, id)
	if err != nil {
		return command.ProjectRemoval{}, projectError(err)
	}
	return p, nil
}

// RemovedStands implements command.ProjectRemovals.
func (h *Project) RemovedStands(ctx context.Context, p undo.Part) (undo.Where, string) {
	if h.removal == nil {
		return undo.Moved, errNoRemoval.Message()
	}
	return h.removal.Stands(ctx, p)
}

// RestoreRemoved implements command.ProjectRemovals.
func (h *Project) RestoreRemoved(ctx context.Context, p undo.Part) error {
	if h.removal == nil {
		return errNoRemoval
	}
	if err := h.removal.Restore(ctx, p); err != nil {
		return projectError(err)
	}
	return nil
}

// FinishRemoved implements command.ProjectRemovals.
func (h *Project) FinishRemoved(ctx context.Context, p undo.Part) {
	if h.removal != nil {
		h.removal.Finish(ctx, p)
	}
}
