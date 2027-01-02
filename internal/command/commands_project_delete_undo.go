package command

import (
	"context"

	"github.com/alexwaumann/code-foundry/internal/store/undo"
)

// projectDeleteUndo is project.delete's undo, nil without b: the project comes back as a removed
// one does, part by part through project.restore, with its folder first, which the delete kept
// in the app's place for held folders rather than put in the Trash. Its question stays in every
// place, unlike a removal's: what goes is a folder with the user's work in it.
func projectDeleteUndo(b ProjectRemovals) *Undo {
	if b == nil {
		return nil
	}
	u := projectRemoveUndo(b)
	u.AskedUnlessToast = false
	u.Prepare = func(ctx context.Context, _ Context, a Args) (UndoPlan, error) {
		p, err := b.RemovalPlan(ctx, a.String("project"))
		if err != nil {
			return UndoPlan{}, err
		}
		return UndoPlan{Label: "Deleted project “" + p.Name + "”", Loses: p.loses()}, nil
	}
	return u
}

// deletedMessage is project.delete's answer for the project called name: where its folder is, by
// whether the delete recorded its undo (ctx's call), which keeps the folder until it runs out.
func deletedMessage(ctx context.Context, name string) string {
	if undo.Recorded(ctx) != "" {
		return "deleted " + name + ": its folder goes to the Trash when its undo runs out"
	}
	return "deleted " + name + ": its folder is in the Trash"
}
