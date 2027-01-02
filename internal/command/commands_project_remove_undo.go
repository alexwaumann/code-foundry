package command

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/store/action"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
	"github.com/alexwaumann/code-foundry/internal/store/workspace"
)

// ProjectRemoval is what removing a project would take, as project.remove's undo prepares for
// it: the project's name, how many of its action runs are running and how many of its terminals
// are open, which the removal stops and no undo starts again.
type ProjectRemoval struct {
	Name      string
	Running   int
	Terminals int
}

// loses is what of p no undo brings back, as UndoPlan.Loses says it: "" when nothing runs.
func (p ProjectRemoval) loses() string {
	switch {
	case p.Running > 0 && p.Terminals > 0:
		return "Its running actions and open terminals were stopped"
	case p.Running == 1:
		return "Its running action was stopped"
	case p.Running > 1:
		return "Its running actions were stopped"
	case p.Terminals == 1:
		return "Its open terminal was closed"
	case p.Terminals > 1:
		return "Its open terminals were closed"
	}
	return ""
}

// ProjectRemovals is the backend of project.remove's undo: the removal records a part for each
// thing it takes (the registration, each action, each place in a workspace), and the worktrees
// the app made for it are held back until the undo ends.
type ProjectRemovals interface {
	// RemovalPlan is what removing the project id would take, or an error where its undo cannot
	// be recorded (too large): the call is then asked, and goes on without one.
	RemovalPlan(ctx context.Context, id string) (ProjectRemoval, error)
	// RemovedStands is how the thing of the part p stands now, beside the removal.
	RemovedStands(ctx context.Context, p undo.Part) (undo.Where, string)
	// RestoreRemoved puts back the registration, the action or the place in a workspace of p
	// (project.restore).
	RestoreRemoved(ctx context.Context, p undo.Part) error
	// FinishRemoved does what the removal held back for p once its undo ended unused: the
	// worktrees go, where that is clearly right then.
	FinishRemoved(ctx context.Context, p undo.Part)
}

// projectRemoveUndo is project.remove's undo. Everything the removal takes comes back: the
// registration under its id, the actions whose names are free, the places in the workspaces and
// the worktrees, which it held back; so the question goes where the toast shows it. What runs is
// the exception: the removal stops its action runs and closes its terminals, the plan says so
// (Loses), and the question stays.
func projectRemoveUndo(b ProjectRemovals) *Undo {
	return &Undo{
		Class:            undo.Exact,
		AskedUnlessToast: true,
		Prepare: func(ctx context.Context, _ Context, a Args) (UndoPlan, error) {
			p, err := b.RemovalPlan(ctx, a.String("project"))
			if err != nil {
				return UndoPlan{}, err
			}
			return UndoPlan{Label: "Removed project “" + p.Name + "”", Loses: p.loses()}, nil
		},
		Stands: func(ctx context.Context, p undo.Part) (undo.Where, string) { return b.RemovedStands(ctx, p) },
		// Every part goes back by project.restore, the places in workspaces too: a part whose
		// project is not back yet is refused as something that may pass, so that one try brings
		// the project back with all of them, rather than a later try without its places.
		Back: func(_ context.Context, p undo.Part) (UndoCall, error) {
			id, err := removedProject(p)
			if err != nil {
				return UndoCall{}, err
			}
			return UndoCall{Command: "project.restore", Args: map[string]string{"project": id}}, nil
		},
		Finish: func(ctx context.Context, p undo.Part) { b.FinishRemoved(ctx, p) },
	}
}

// removedProject is the project of a part of project.remove's undo that project.restore puts back.
func removedProject(p undo.Part) (string, error) {
	switch {
	case strings.HasPrefix(p.ID, "project:"):
		r, err := project.ParseRegistration(p)
		return r.ID, err
	case strings.HasPrefix(p.ID, "action:"):
		a, err := action.ParseActionPart(p)
		return a.ProjectID, err
	case workspace.IsMembershipPart(p):
		c, err := workspace.ParseChange(p)
		return c.RemovedProject(), err
	}
	return "", fmt.Errorf("the part %s is not one of a project's removal", p.ID)
}

// projectRestoreCommand is project.restore: the way back of project.remove's undo for each of
// its parts (the registration, the actions, the places in workspaces), which only undo.run runs
// (ForUndo), with what the removal recorded (UndoingIn). Arguments of anybody's own could
// register a folder with any name, or give a project any command as an action.
func projectRestoreCommand(b ProjectRemovals) Command {
	return Command{
		Name:     "project.restore",
		Internal: ForUndo, NoPalette: true, NoKeybinding: true, NoIndex: true,
		JSON:  NoJSON,
		Title: "Restore Project",
		Description: "Put back what project.remove or project.delete took, as its undo recorded it: the project, under its id, with its " +
			"name and include patterns, the folder that a delete kept, its actions whose names are free, and its places in workspaces.",
		Category: "Project",
		Args: []ArgSpec{
			{Name: "project", Type: String, Required: true, Positional: true, Description: "The id of the project that was removed"},
		},
		Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
			p, ok := UndoingIn(ctx)
			if !ok {
				return Result{}, errors.New("project.restore runs only as an undo's way back")
			}
			id, err := removedProject(p)
			if err != nil {
				return Result{}, err
			}
			if id != a.String("project") {
				return Result{}, fmt.Errorf("the undo recorded project %s, not %s", id, a.String("project"))
			}
			if err := b.RestoreRemoved(ctx, p); err != nil {
				return Result{}, err
			}
			return Result{Message: "restored " + p.ID}, nil
		},
	}
}
