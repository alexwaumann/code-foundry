package command

import (
	"context"

	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
)

// branchDeleteUndo is git.branch.delete's undo: a part for each place the branch went from, here
// and origin's (project.BranchGone, which the store records before it deletes), each made again
// at the commit it was at by git.branch.restore, which only an undo runs. What the delete did on
// GitHub stays: the pull requests that it moved to the default branch stay there, and those that
// GitHub closed with a forced one stay closed.
func branchDeleteUndo(b ProjectBackend) *Undo {
	return &Undo{
		Class: undo.Compensating,
		Prepare: func(_ context.Context, _ Context, a Args) (UndoPlan, error) {
			branch := quoted(a.String("branch"))
			if !a.Bool("remote") {
				return UndoPlan{Label: "Deleted branch " + branch}, nil
			}
			loses := "Pull requests moved off it stay where they went"
			if a.Bool("force") {
				loses = "Pull requests that GitHub closed with it stay closed"
			}
			return UndoPlan{Label: "Deleted branch " + branch + " here and on origin", Loses: loses}, nil
		},
		Stands: func(ctx context.Context, p undo.Part) (undo.Where, string) {
			g, err := project.ParseBranchGone(p)
			if err != nil {
				return undo.Moved, err.Error()
			}
			return b.BranchStands(ctx, g)
		},
		Back: func(_ context.Context, p undo.Part) (UndoCall, error) {
			g, err := project.ParseBranchGone(p)
			if err != nil {
				return UndoCall{}, err
			}
			args := map[string]string{"project": g.Project, "branch": g.Branch}
			if g.Origin {
				args["origin-commit"] = g.Tip
			} else {
				args["commit"] = g.Tip
			}
			return UndoCall{Command: "git.branch.restore", Args: args}, nil
		},
	}
}
