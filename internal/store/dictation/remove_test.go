package dictation_test

import (
	"errors"
	"fmt"
	"reflect"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/db/dbtest"
	"github.com/alexwaumann/code-foundry/internal/store/dictation"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
)

// removeUndoable removes spell as a call with an undo does, and returns the undo's one part.
func removeUndoable(t *testing.T, s *dictation.Store, spell string) undo.Part {
	t.Helper()
	m := undo.New(undo.Options{DB: dbtest.Open(t)})
	r := m.Recorder(undo.Plan{Command: "dictation.vocabulary.remove", Principal: undo.User, Class: undo.Exact, Label: "Removed a word from the vocabulary"})
	ctx := undo.WithRecorder(t.Context(), r)
	if err := s.RemoveTerm(ctx, spell); err != nil {
		t.Fatal(err)
	}
	u, warning := r.Made(ctx)
	if u == nil || warning != "" || len(u.Parts) != 1 {
		t.Fatalf("undo %+v %q", u, warning)
	}
	return u.Parts[0]
}

// The undo of a removal puts the term back as it was, where it was, while nothing has taken its
// place since; its id and its reasons name no word.
func TestRemoveTermUndo(t *testing.T) {
	had := terms{{Spell: "kubectl", Misheard: forms("cube control")}, {Spell: "Kowalczyk", Misheard: forms("koval chick"), Learned: true}, {Spell: "tmux"}}
	for _, tt := range []struct {
		name  string
		since func(*testing.T, *dictation.Store) error
		where undo.Where
		want  terms
	}{
		{"as left", nil, undo.AsLeft, had},
		{"back already", func(_ *testing.T, s *dictation.Store) error {
			return s.AddTerm(term{Spell: "Kowalczyk", Misheard: forms("koval chick")})
		}, undo.Moved, terms{had[0], had[2], {Spell: "Kowalczyk", Misheard: forms("koval chick")}}}, // added by hand: not learned
		{"back as it was", func(t *testing.T, s *dictation.Store) error {
			return learnAgain(t, s)
		}, undo.AsBefore, terms{had[0], had[2], had[1]}},
		{"its form is another's", func(_ *testing.T, s *dictation.Store) error {
			return s.AddTerm(term{Spell: "Kowalski", Misheard: forms("koval chick")})
		}, undo.Moved, terms{had[0], had[2], {Spell: "Kowalski", Misheard: forms("koval chick")}}},
	} {
		t.Run(tt.name, func(t *testing.T) {
			h := learnHarness(t, had, nil)
			p := removeUndoable(t, h.store, "kowalczyk")
			if tt.since != nil {
				if err := tt.since(t, h.store); err != nil {
					t.Fatal(err)
				}
			}
			w, why := h.store.RemoveStands(p)
			if w != tt.where {
				t.Errorf("stands %v %q, want %v", w, why, tt.where)
			}
			err := h.store.RestoreTerm(p)
			if (err == nil) != (tt.where == undo.AsLeft) || err != nil && !errors.Is(err, undo.ErrMoved) {
				t.Errorf("restore: %v", err)
			}
			if got := h.store.Vocabulary(); !reflect.DeepEqual(terms(got), tt.want) {
				t.Errorf("the list is %+v, want %+v", got, tt.want)
			}
			if said := strings.ToLower(why + fmt.Sprint(err) + p.ID); strings.Contains(said, "kowal") || strings.Contains(said, "koval") {
				t.Errorf("a reason or the id has the term: %s", said)
			}
		})
	}
}

// learnAgain teaches the removed term again from a new correction, as it was learned.
func learnAgain(t *testing.T, s *dictation.Store) error {
	t.Helper()
	if got := s.Learn(t.Context(), []dictation.Corrected{{Written: "Ask koval chick again.", Edited: "Ask Kowalczyk again."}}); len(got) != 1 {
		return fmt.Errorf("learned %+v", got)
	}
	return nil
}
