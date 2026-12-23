package dictation

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"unicode"

	"golang.org/x/text/unicode/norm"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/dictate"
	"github.com/alexwaumann/code-foundry/internal/pagestorage"
)

// The user's word list (docs/notes/dictation-vocabulary.md): one file, and no part of the
// snapshot, of an event, of an error or of the log, which say at most that it changed.

// Its bounds.
const (
	MaxTerms    = 500
	MaxMisheard = 16
	// MaxTermLen is in characters, of a term and of a misheard form.
	MaxTermLen = 64
)

// Errors. None of them names a word.
var (
	ErrTermInvalid    = errors.New("this cannot be in the vocabulary")
	ErrTermTaken      = errors.New("another term of the vocabulary is spelled or misheard like that already")
	ErrTermUnknown    = errors.New("no such term in the vocabulary")
	ErrVocabularyFull = fmt.Errorf("the vocabulary is full (%d terms, %d misheard forms each)", MaxTerms, MaxMisheard)
)

// VocabularyChanged is published on the bus when the word list changed. It has none of its words:
// Vocabulary returns them.
type VocabularyChanged struct{}

// vocabularyFile is the file's contents.
type vocabularyFile struct {
	Terms []dictate.Term `json:"terms"`
}

// vocabulary is the list as the store holds it. Store.mu guards it.
type vocabulary struct {
	ready *dictate.Vocabulary
	// err is why the file could not be read; the list is then left as it is on disk.
	err error
	// dropped has the spellings and the misheard forms that were taken off by hand since the daemon
	// started (dropKey): a correction does not bring them back.
	dropped map[string]bool
}

// loadVocabularyLocked reads the file. An entry that would be refused now is skipped.
func (s *Store) loadVocabularyLocked() {
	if s.opts.Vocabulary == "" {
		return
	}
	b, err := os.ReadFile(s.opts.Vocabulary)
	if errors.Is(err, fs.ErrNotExist) {
		return
	}
	var f vocabularyFile
	if err == nil && json.Unmarshal(b, &f) != nil {
		err = errors.New("it is not a vocabulary file") // the decoder's error quotes it
	}
	if err != nil {
		s.vocab.err = fmt.Errorf("read the vocabulary: %w", err)
		s.log.Warn("the dictation vocabulary was not read", "err", err)
		return
	}
	var terms []dictate.Term
	for _, t := range f.Terms {
		if clean, err := cleanTerm(t); err == nil && len(terms) < MaxTerms && free(terms, clean, -1) {
			terms = append(terms, clean)
		}
	}
	s.vocab.ready = dictate.NewVocabulary(terms)
	s.log.Info("dictation vocabulary read", "terms", len(terms), "skipped", len(f.Terms)-len(terms))
}

// Vocabulary is the word list, the oldest entry first.
func (s *Store) Vocabulary() []dictate.Term {
	s.mu.Lock()
	defer s.mu.Unlock()
	return slices.Clone(s.vocab.ready.Terms())
}

// AddTerm adds t by hand. For a term the list has, however its capitals were written, it adds the
// misheard forms and takes the new spelling.
func (s *Store) AddTerm(t dictate.Term) error {
	t.Learned = false
	t, err := cleanTerm(t)
	if err != nil {
		return err
	}
	return s.changeVocabulary(func(terms []dictate.Term) ([]dictate.Term, error) {
		i := findTerm(terms, t.Spell)
		if i < 0 {
			return append(terms, t), check(terms, t, -1)
		}
		t.Misheard = append(slices.Clone(terms[i].Misheard), t.Misheard...)
		if t, err = cleanTerm(t); err != nil {
			return nil, err
		}
		terms[i] = t
		return terms, check(terms, t, i)
	})
}

// EditTerm puts t in the place of the term spelled spell, whose spelling stays when t has none and
// whose misheard forms stay with keepMisheard.
func (s *Store) EditTerm(spell string, t dictate.Term, keepMisheard bool) error {
	t.Learned = false
	return s.changeVocabulary(func(terms []dictate.Term) ([]dictate.Term, error) {
		i := findTerm(terms, spell)
		if i < 0 {
			return nil, ErrTermUnknown
		}
		if cleanText(t.Spell) == "" {
			t.Spell = terms[i].Spell
		}
		if keepMisheard {
			t.Misheard = terms[i].Misheard
		}
		t, err := cleanTerm(t)
		if err != nil {
			return nil, err
		}
		if j := findTerm(terms, t.Spell); j >= 0 && j != i {
			return nil, ErrTermTaken
		}
		terms[i] = t
		return terms, check(terms, t, i)
	})
}

// RemoveTerm takes the term spelled spell off the list.
func (s *Store) RemoveTerm(spell string) error {
	return s.changeVocabulary(func(terms []dictate.Term) ([]dictate.Term, error) {
		i := findTerm(terms, spell)
		if i < 0 {
			return nil, ErrTermUnknown
		}
		return slices.Delete(terms, i, i+1), nil
	})
}

// changeVocabulary writes what change, made by hand, makes of a copy of the list.
func (s *Store) changeVocabulary(change func([]dictate.Term) ([]dictate.Term, error)) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	had := s.vocab.ready.Terms()
	if err := s.changeVocabularyLocked(change); err != nil {
		return err
	}
	if s.vocab.dropped == nil {
		s.vocab.dropped = map[string]bool{}
	}
	for _, key := range dropKeys(had) {
		s.vocab.dropped[key] = true
	}
	for _, key := range dropKeys(s.vocab.ready.Terms()) {
		delete(s.vocab.dropped, key)
	}
	return nil
}

func (s *Store) changeVocabularyLocked(change func([]dictate.Term) ([]dictate.Term, error)) error {
	if s.vocab.err != nil {
		return s.vocab.err
	}
	terms, err := change(slices.Clone(s.vocab.ready.Terms()))
	if err != nil {
		return err
	}
	if s.opts.Vocabulary != "" {
		b, err := json.MarshalIndent(vocabularyFile{Terms: append([]dictate.Term{}, terms...)}, "", "  ")
		if err == nil {
			err = os.MkdirAll(filepath.Dir(s.opts.Vocabulary), 0o700)
		}
		if err == nil {
			err = pagestorage.WriteAtomic(s.opts.Vocabulary, append(b, '\n'))
		}
		if err != nil {
			return fmt.Errorf("write the vocabulary: %w", err)
		}
	}
	s.vocab.ready = dictate.NewVocabulary(terms)
	s.log.Info("dictation vocabulary changed", "terms", len(terms))
	bus.Publish(s.opts.Bus, VocabularyChanged{})
	return nil
}

func findTerm(terms []dictate.Term, spell string) int {
	spell = cleanText(spell)
	return slices.IndexFunc(terms, func(t dictate.Term) bool { return strings.EqualFold(t.Spell, spell) })
}

// check reports why t cannot be entry i of terms (-1: a new one).
func check(terms []dictate.Term, t dictate.Term, i int) error {
	switch {
	case i < 0 && len(terms) >= MaxTerms, len(t.Misheard) > MaxMisheard:
		return ErrVocabularyFull
	case !free(terms, t, i):
		return ErrTermTaken
	}
	return nil
}

// free reports whether nothing of t is heard as another entry than i is: one sound has one spelling.
func free(terms []dictate.Term, t dictate.Term, i int) bool {
	taken := map[string]bool{}
	for j, other := range terms {
		if j == i {
			continue
		}
		if strings.EqualFold(other.Spell, t.Spell) {
			return false
		}
		// "C++" is no "C": only a form can claim a key that a spelling has.
		taken[dictate.TermKey(other.Spell)] = true
		for _, m := range other.Misheard {
			key := dictate.TermKey(m)
			taken[key] = true
			if key == dictate.TermKey(t.Spell) {
				return false
			}
		}
	}
	return !slices.ContainsFunc(t.Misheard, func(m string) bool { return taken[dictate.TermKey(m)] })
}

// cleanTerm is t as it is stored, or why it cannot be.
func cleanTerm(t dictate.Term) (dictate.Term, error) {
	out := dictate.Term{Spell: cleanText(t.Spell), Learned: t.Learned}
	if err := checkText("a term", out.Spell, 1); err != nil {
		return out, err
	}
	seen := map[string]bool{}
	for _, m := range t.Misheard {
		m = cleanText(strings.ReplaceAll(m, ",", " ")) // the settings page has commas between them
		if m == "" || m == out.Spell {
			continue
		}
		if err := checkText("a misheard form", m, 2); err != nil {
			return out, err
		}
		if key := dictate.TermKey(m); !seen[key] {
			seen[key] = true
			out.Misheard = append(out.Misheard, m)
		}
	}
	return out, nil
}

func cleanText(s string) string { return norm.NFC.String(strings.Join(strings.Fields(s), " ")) }

func checkText(what, s string, least int) error {
	key := strings.ReplaceAll(dictate.TermKey(s), " ", "")
	switch {
	case !strings.EqualFold(strings.ToValidUTF8(s, ""), s), strings.ContainsFunc(s, func(r rune) bool { return !unicode.IsPrint(r) }):
		return fmt.Errorf("%w: %s is text on one line", ErrTermInvalid, what)
	case len([]rune(s)) > MaxTermLen:
		return fmt.Errorf("%w: %s has %d characters at most", ErrTermInvalid, what, MaxTermLen)
	case len([]rune(key)) < least && least == 1:
		return fmt.Errorf("%w: %s needs a letter or a digit", ErrTermInvalid, what)
	case len([]rune(key)) < least:
		return fmt.Errorf("%w: %s needs %d letters or digits", ErrTermInvalid, what, least)
	}
	return nil
}
