package command

import (
	"context"

	"github.com/alexwaumann/code-foundry/internal/store/ember"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
)

// forgetUndo is the undo of ember.memory.remove: one part, the line that went, put back with
// ember.memory.add, which hands it to the store (RestoreMemory). That puts it back as it was, with
// its id and date, where it was, and takes out of the screening what the forget added; only while
// no line has its id again and the screening still has all that the forget added.
//
// The memory is private: the label, the part's id (the row's) and every reason carry no word of
// it. The line is in the part's data, which the undo store erases once the undo ends.
func forgetUndo(store EmberBackend) *Undo {
	return &Undo{
		Class: undo.Exact,
		Prepare: func(context.Context, Context, Args) (UndoPlan, error) {
			return UndoPlan{Label: "Forgot a memory"}, nil
		},
		Stands: func(_ context.Context, p undo.Part) (undo.Where, string) { return store.ForgetStands(p) },
		Back: func(_ context.Context, p undo.Part) (UndoCall, error) {
			e, err := ember.ForgottenEntry(p)
			if err != nil {
				return UndoCall{}, err
			}
			return UndoCall{Command: "ember.memory.add", Args: map[string]string{"text": e.Text, "kind": e.Kind}}, nil
		},
		Finish: func(_ context.Context, p undo.Part) { store.FinishForget(p) },
	}
}
