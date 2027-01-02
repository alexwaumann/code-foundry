package dictation

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"

	"github.com/alexwaumann/code-foundry/internal/dictate"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
)

// removed is the part of RemoveTerm's undo: the term as it was and where. Its id is "1", so that
// nothing shared has a word.
type removed struct {
	Term dictate.Term `json:"term"`
	At   int          `json:"at"`
}

func parseRemoved(p undo.Part) (removed, error) {
	var r removed
	if err := json.Unmarshal(p.Data, &r); err != nil || r.Term.Spell == "" {
		return removed{}, errors.New("not the part of a removal")
	}
	return r, nil
}

// RemoveTerm takes the term spelled spell off the list. The undo of ctx's call, if it records one,
// is written before the file is (RestoreTerm puts the term back).
func (s *Store) RemoveTerm(ctx context.Context, spell string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.vocab.err != nil {
		return s.vocab.err
	}
	terms := slices.Clone(s.vocab.ready.Terms())
	i := findTerm(terms, spell)
	if i < 0 {
		return ErrTermUnknown
	}
	data, err := json.Marshal(removed{Term: terms[i], At: i})
	if err != nil {
		return fmt.Errorf("the undo of a removal: %w", err)
	}
	part := undo.Part{ID: "1", Data: data}
	if err := undo.RecordPending(ctx, part); err != nil {
		return err
	}
	if err := s.setVocabularyLocked(slices.Delete(terms, i, i+1)); err != nil {
		undo.Happened(ctx)
		return err
	}
	undo.Happened(ctx, part)
	return nil
}

// RemovedSpelling is the spelling of the term that the part p of RemoveTerm's undo puts back, as
// its way back (dictation.vocabulary.add) names it.
func RemovedSpelling(p undo.Part) (string, error) {
	r, err := parseRemoved(p)
	return r.Term.Spell, err
}

// RemoveStands is how the term of p, RemoveTerm's part, stands now: gone as the removal left it,
// back as it was, or changed since. The reason names no word.
func (s *Store) RemoveStands(p undo.Part) (undo.Where, string) {
	r, err := parseRemoved(p)
	if err != nil {
		return undo.Moved, err.Error()
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return removeStands(s.vocab.ready.Terms(), r)
}

func removeStands(terms []dictate.Term, r removed) (undo.Where, string) {
	if i := findTerm(terms, r.Term.Spell); i >= 0 {
		if sameTerm(terms[i], r.Term) {
			return undo.AsBefore, ""
		}
		return undo.Moved, "the word is in the vocabulary again, changed"
	}
	if err := check(terms, r.Term, -1); errors.Is(err, ErrVocabularyFull) {
		return undo.Moved, "the vocabulary is full now"
	} else if err != nil {
		return undo.Moved, "another word has its spelling or a misheard form now"
	}
	return undo.AsLeft, ""
}

// RestoreTerm puts back the term of p, RemoveTerm's part, where it was: only while it stands as the
// removal left it, under the store's lock; else undo.ErrMoved.
func (s *Store) RestoreTerm(p undo.Part) error {
	r, err := parseRemoved(p)
	if err != nil {
		return fmt.Errorf("%w: %w", ErrTermInvalid, err)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.vocab.err != nil {
		return s.vocab.err
	}
	terms := slices.Clone(s.vocab.ready.Terms())
	if w, why := removeStands(terms, r); w != undo.AsLeft {
		return fmt.Errorf("%w: %s", undo.ErrMoved, why)
	}
	return s.setVocabularyLocked(slices.Insert(terms, min(max(r.At, 0), len(terms)), r.Term))
}
