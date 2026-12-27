package dictation

import (
	"errors"
	"slices"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/dictate"
)

// Learned is an entry of the word list that a correction added or changed.
type Learned struct {
	// After is the entry as learning left it, Before as it was, nil for a new one.
	After  dictate.Term
	Before *dictate.Term
}

// Learn adds what the user taught by making edited out of written, a text dictation wrote in one of
// the app's composers (dictate.Corrections). The user asked for nothing, so what cannot be added is
// left out without a word: a full list, a sound that has a spelling already, a term or a form that
// was taken off by hand.
func (s *Store) Learn(written, edited string) []Learned {
	s.mu.Lock()
	on := s.enabled && s.prefs.LearnCorrections && s.vocab.err == nil
	s.mu.Unlock()
	if !on {
		return nil
	}
	taught := dictate.Corrections(written, edited)
	s.mu.Lock()
	defer s.mu.Unlock()
	var out []Learned
	for _, c := range taught {
		t := c.Term
		t.Misheard = slices.DeleteFunc(t.Misheard, func(m string) bool { return s.vocab.dropped[formKey(t.Spell, m)] })
		if s.vocab.dropped[spellKey(t.Spell)] {
			continue
		}
		var learned Learned
		err := s.changeVocabularyLocked(func(terms []dictate.Term) (list []dictate.Term, err error) {
			list, learned, err = learn(terms, t, c.Heard)
			return list, err
		})
		if err == nil {
			out = append(out, learned)
		}
	}
	return out
}

// Unlearn takes back what Learn answered, the newest first, as one term may have learned two forms:
// an entry is again all that it was, learned or not, and a new one is gone. One that has changed
// since is left as it is, and so is one whose old form is another entry's by now. It counts what it
// took back, and Learn does not bring that again.
func (s *Store) Unlearn(learned []Learned) (int, error) {
	n := 0
	for _, l := range slices.Backward(learned) {
		err := s.changeVocabulary(func(terms []dictate.Term) ([]dictate.Term, error) { return unlearn(terms, l) })
		switch {
		case err == nil:
			n++
		case !errors.Is(err, errTermChanged) && !errors.Is(err, ErrTermTaken) && !errors.Is(err, ErrTermInvalid):
			return n, err
		}
	}
	return n, nil
}

var errTermChanged = errors.New("the term has changed since")

func unlearn(terms []dictate.Term, l Learned) ([]dictate.Term, error) {
	i := findTerm(terms, l.After.Spell)
	if i < 0 || terms[i].Spell != l.After.Spell || terms[i].Learned != l.After.Learned || !slices.Equal(terms[i].Misheard, l.After.Misheard) {
		return nil, errTermChanged
	}
	if l.Before == nil {
		return slices.Delete(terms, i, i+1), nil
	}
	before, err := cleanTerm(*l.Before)
	if err != nil {
		return nil, err
	}
	terms[i] = before
	return terms, check(terms, before, i)
}

// learn puts t, a learned term, into terms, in the place of heard.
func learn(terms []dictate.Term, t dictate.Term, heard string) ([]dictate.Term, Learned, error) {
	t, err := cleanTerm(t)
	if err != nil {
		return nil, Learned{}, err
	}
	i := findTerm(terms, t.Spell)
	if i < 0 {
		// A learned spelling that the user corrects was learned wrong, from their own typo for one.
		if i = findTerm(terms, heard); i >= 0 && !terms[i].Learned {
			i = -1
		}
	} else {
		t.Spell = terms[i].Spell
	}
	if i < 0 {
		return append(terms, t), Learned{After: t}, check(terms, t, -1)
	}
	before := terms[i]
	t.Learned = before.Learned
	t.Misheard = append(slices.Clone(before.Misheard), t.Misheard...)
	if t, err = cleanTerm(t); err != nil {
		return nil, Learned{}, err
	}
	if t.Spell == before.Spell && len(t.Misheard) == len(before.Misheard) {
		return nil, Learned{}, ErrTermTaken // nothing new
	}
	terms[i] = t
	return terms, Learned{After: t, Before: &before}, check(terms, t, i)
}

// dropKeys are the keys of vocabulary.dropped for everything terms have.
func dropKeys(terms []dictate.Term) []string {
	var keys []string
	for _, t := range terms {
		keys = append(keys, spellKey(t.Spell))
		for _, m := range t.Misheard {
			keys = append(keys, formKey(t.Spell, m))
		}
	}
	return keys
}

func spellKey(spell string) string { return strings.ToLower(cleanText(spell)) }

func formKey(spell, form string) string { return spellKey(spell) + "\n" + dictate.TermKey(form) }
