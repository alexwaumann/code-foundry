package command

import (
	"context"

	"github.com/alexwaumann/code-foundry/internal/store/undo"
)

// The undos of the vocabulary. Its words are in no snapshot, event, error or log, so neither the
// label nor a part's id nor a reason has one: a part's id is an ordinal, and the term is in its
// data, which the undo store erases once the undo ends.

// learnUndo is the undo of dictation.learn: a part for each term it added or changed, taken back
// with dictation.vocabulary.remove, which hands it to the store (Unlearn). That makes the term
// again all that it was, or takes a new one off, while it stands as learning left it.
func learnUndo(b DictationBackend) *Undo {
	return &Undo{
		Class: undo.Exact,
		Prepare: func(context.Context, Context, Args) (UndoPlan, error) {
			return UndoPlan{Label: "Learned from your corrections"}, nil
		},
		Stands: func(_ context.Context, p undo.Part) (undo.Where, string) { return b.LearnStands(p) },
		Back: func(_ context.Context, p undo.Part) (UndoCall, error) {
			spell, err := b.LearnedSpelling(p)
			if err != nil {
				return UndoCall{}, err
			}
			return UndoCall{Command: "dictation.vocabulary.remove", Args: map[string]string{"term": spell}}, nil
		},
	}
}

// removeTermUndo is the undo of dictation.vocabulary.remove: the term, put back where it was with
// dictation.vocabulary.add, which hands it to the store (RestoreTerm), while nothing has its
// spelling or a form of it since.
func removeTermUndo(b DictationBackend) *Undo {
	return &Undo{
		Class: undo.Exact,
		Prepare: func(context.Context, Context, Args) (UndoPlan, error) {
			return UndoPlan{Label: "Removed a word from the vocabulary"}, nil
		},
		Stands: func(_ context.Context, p undo.Part) (undo.Where, string) { return b.RemoveStands(p) },
		Back: func(_ context.Context, p undo.Part) (UndoCall, error) {
			spell, err := b.RemovedSpelling(p)
			if err != nil {
				return UndoCall{}, err
			}
			return UndoCall{Command: "dictation.vocabulary.add", Args: map[string]string{"term": spell}}, nil
		},
	}
}
