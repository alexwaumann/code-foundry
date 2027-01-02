package api

import (
	"context"
	"errors"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/dictate"
	"github.com/alexwaumann/code-foundry/internal/store/dictation"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// DictationVocabulary is the word list of the dictation store, which dictation.vocabulary.* read
// and change.
type DictationVocabulary interface {
	Vocabulary() []dictate.Term
	AddTerm(t dictate.Term) error
	EditTerm(spell string, t dictate.Term, keepMisheard bool) error
	RemoveTerm(ctx context.Context, spell string) error
	Learn(ctx context.Context, texts []dictation.Corrected) []dictation.Learned
	LearnStands(p undo.Part) (undo.Where, string)
	Unlearn(p undo.Part) error
	RemoveStands(p undo.Part) (undo.Where, string)
	RestoreTerm(p undo.Part) error
}

// AddTerm adds a term, or misheard forms to one.
func (h *Dictation) AddTerm(_ context.Context, term *v1.DictationTerm) error {
	if err := h.store.AddTerm(termFromProto(term)); err != nil {
		return vocabularyError(err)
	}
	return nil
}

// EditTerm puts a term in another's place.
func (h *Dictation) EditTerm(_ context.Context, spelling string, term *v1.DictationTerm, keepMisheard bool) error {
	if err := h.store.EditTerm(spelling, termFromProto(term), keepMisheard); err != nil {
		return vocabularyError(err)
	}
	return nil
}

// RemoveTerm takes a term off the list, with the undo of ctx's call (RestoreTerm).
func (h *Dictation) RemoveTerm(ctx context.Context, spelling string) error {
	if err := h.store.RemoveTerm(ctx, spelling); err != nil {
		return vocabularyError(err)
	}
	return nil
}

// Learn learns from the texts the user corrected (dictation.learn, the window's alone), with the
// undo of ctx's call (Unlearn).
func (h *Dictation) Learn(ctx context.Context, texts []command.DictationCorrection) []command.LearnedDictationTerm {
	in := make([]dictation.Corrected, len(texts))
	for i, c := range texts {
		in[i] = dictation.Corrected{Written: c.Written, Edited: c.Edited}
	}
	var out []command.LearnedDictationTerm
	for _, l := range h.store.Learn(ctx, in) {
		learned := command.LearnedDictationTerm{After: pageTerm(l.After)}
		if l.Before != nil {
			before := pageTerm(*l.Before)
			learned.Before = &before
		}
		out = append(out, learned)
	}
	return out
}

// LearnStands is how the term of a part of Learn's undo stands now.
func (h *Dictation) LearnStands(p undo.Part) (undo.Where, string) { return h.store.LearnStands(p) }

// Unlearn takes back a part of Learn's undo, while the term stands as learning left it.
func (h *Dictation) Unlearn(_ context.Context, p undo.Part) error {
	return undoError(h.store.Unlearn(p))
}

// RemoveStands is how the term of RemoveTerm's undo stands now.
func (h *Dictation) RemoveStands(p undo.Part) (undo.Where, string) { return h.store.RemoveStands(p) }

// RestoreTerm puts back the term of RemoveTerm's undo, while it stands as the removal left it.
func (h *Dictation) RestoreTerm(_ context.Context, p undo.Part) error {
	return undoError(h.store.RestoreTerm(p))
}

// LearnedSpelling is the spelling that a part of Learn's undo gave its term.
func (h *Dictation) LearnedSpelling(p undo.Part) (string, error) { return dictation.LearnedSpelling(p) }

// RemovedSpelling is the spelling of the term that RemoveTerm's undo puts back.
func (h *Dictation) RemovedSpelling(p undo.Part) (string, error) { return dictation.RemovedSpelling(p) }

// undoError is err of a way back: undo.ErrMoved as it is, for undo.run to tell apart.
func undoError(err error) error {
	if err == nil || errors.Is(err, undo.ErrMoved) {
		return err
	}
	return vocabularyError(err)
}

func pageTerm(t dictate.Term) pageapi.DictationTerm {
	return pageapi.DictationTerm{Term: t.Spell, Misheard: append([]string{}, t.Misheard...), Learned: t.Learned}
}

func vocabularyError(err error) error {
	switch {
	case errors.Is(err, dictation.ErrTermInvalid):
		return connect.NewError(connect.CodeInvalidArgument, err)
	case errors.Is(err, dictation.ErrTermUnknown):
		return connect.NewError(connect.CodeNotFound, err)
	case errors.Is(err, dictation.ErrTermTaken), errors.Is(err, dictation.ErrVocabularyFull):
		return connect.NewError(connect.CodeFailedPrecondition, err)
	}
	return connect.NewError(connect.CodeInternal, err)
}

func termFromProto(t *v1.DictationTerm) dictate.Term {
	return dictate.Term{Spell: t.GetSpelling(), Misheard: t.GetMisheard()}
}
