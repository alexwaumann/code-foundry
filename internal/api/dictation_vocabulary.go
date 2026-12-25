package api

import (
	"context"
	"errors"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/dictate"
	"github.com/alexwaumann/code-foundry/internal/store/dictation"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// DictationVocabulary is the word list of the dictation store, which dictation.vocabulary.* read
// and change.
type DictationVocabulary interface {
	Vocabulary() []dictate.Term
	AddTerm(t dictate.Term) error
	EditTerm(spell string, t dictate.Term, keepMisheard bool) error
	RemoveTerm(spell string) error
	Learn(written, edited string) []dictation.Learned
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

// RemoveTerm takes a term off the list.
func (h *Dictation) RemoveTerm(_ context.Context, spelling string) error {
	if err := h.store.RemoveTerm(spelling); err != nil {
		return vocabularyError(err)
	}
	return nil
}

// Learn learns from the texts the user corrected (dictation.learn, the window's alone).
func (h *Dictation) Learn(_ context.Context, texts []command.DictationCorrection) []command.LearnedDictationTerm {
	var out []command.LearnedDictationTerm
	for _, c := range texts {
		for _, l := range h.store.Learn(c.Written, c.Edited) {
			learned := command.LearnedDictationTerm{Term: l.Spell}
			if l.Before != nil {
				learned.Before = &pageapi.DictationTerm{Term: l.Before.Spell, Misheard: append([]string{}, l.Before.Misheard...), Learned: l.Before.Learned}
			}
			out = append(out, learned)
		}
	}
	return out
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
