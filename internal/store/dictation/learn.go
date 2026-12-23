package dictation

import (
	"slices"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/dictate"
)

// Learned is an entry of the word list that a correction added or changed.
type Learned struct {
	Spell string
	// Before is the entry as it was, nil for a new one.
	Before *dictate.Term
}

// Learn adds what the user taught by making edited out of written, a text dictation wrote in one of
// the app's composers (dictate.Corrections, docs/notes/dictation-corrections.md). The user asked for
// nothing, so what cannot be added is left out without a word: a full list, a sound that has a
// spelling already, a term or a form that was taken off by hand.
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
		return append(terms, t), Learned{Spell: t.Spell}, check(terms, t, -1)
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
	return terms, Learned{Spell: t.Spell, Before: &before}, check(terms, t, i)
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
