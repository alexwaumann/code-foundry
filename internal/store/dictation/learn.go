package dictation

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/dictate"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
)

// Corrected is a text as dictation wrote it in one of the app's composers, and as the user left it.
type Corrected struct {
	Written, Edited string
}

// Learned is a term of the word list that one Learn added or changed: After as learning left it,
// Before as it was, nil for a new one. It is the part of Learn's undo, whose id is its ordinal, so
// that nothing shared has a word.
type Learned struct {
	After  dictate.Term  `json:"after"`
	Before *dictate.Term `json:"before,omitempty"`
}

// Forms is how many misheard forms learning gave the term.
func (l Learned) Forms() int {
	if l.Before == nil {
		return len(l.After.Misheard)
	}
	return len(l.After.Misheard) - len(l.Before.Misheard)
}

// maxSeen bounds the corrections that Learn remembers having seen.
const maxSeen = 1000

// Learn adds what the user taught by making each text's Edited out of its Written
// (dictate.Corrections), in one write, with one undo of a part for each term (undo.RecordPending).
// The user asked for nothing, so what cannot be added is left out without a word: a full list, a
// sound that has a spelling already.
//
// A text it saw before teaches nothing again, so that only a new correction brings back what the
// user took off by hand or took back with the undo. It keeps salted hashes of them, in memory.
func (s *Store) Learn(ctx context.Context, texts []Corrected) []Learned {
	s.mu.Lock()
	on := s.enabled && s.prefs.LearnCorrections && s.vocab.err == nil
	var (
		fresh []Corrected // the texts not seen before, which alone teach
		seen  []string    // their hashes
	)
	for _, text := range texts {
		if h := s.seenKey(text); on && !slices.Contains(s.vocab.seen, h) && !slices.Contains(seen, h) {
			fresh, seen = append(fresh, text), append(seen, h)
		}
	}
	s.mu.Unlock()
	if len(fresh) == 0 {
		return nil
	}
	var taught []dictate.Correction
	for _, text := range fresh {
		taught = append(taught, dictate.Corrections(text.Written, text.Edited)...)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	defer func() { s.saw(seen) }()
	if s.vocab.err != nil {
		return nil
	}
	terms := slices.Clone(s.vocab.ready.Terms())
	var (
		out []Learned
		at  = map[string]int{} // out's index by the spelling's key
	)
	for _, c := range taught {
		next, l, err := learn(slices.Clone(terms), c.Term, c.Heard)
		if err != nil {
			continue
		}
		terms = next
		from := spellKey(l.After.Spell)
		if l.Before != nil {
			from = spellKey(l.Before.Spell)
		}
		if i, ok := at[from]; ok { // a term that this call learned already: one part
			out[i].After = l.After
			delete(at, from)
			at[spellKey(l.After.Spell)] = i
			continue
		}
		at[spellKey(l.After.Spell)] = len(out)
		out = append(out, l)
	}
	if len(out) == 0 {
		return nil
	}
	parts := make([]undo.Part, len(out))
	for i, l := range out {
		data, err := json.Marshal(l)
		if err != nil {
			return nil
		}
		parts[i] = undo.Part{ID: strconv.Itoa(i + 1), Data: data}
	}
	if err := undo.RecordPending(ctx, parts...); err != nil {
		s.log.Warn("dictation: learned nothing: its undo was not recorded", "err", err)
		return nil
	}
	if err := s.setVocabularyLocked(terms); err != nil {
		undo.Happened(ctx)
		s.log.Warn("dictation: learned nothing", "err", err)
		return nil
	}
	undo.Happened(ctx, parts...)
	return out
}

// seenKey is text's hash, with a salt of this run's so that it names no text anywhere else.
func (s *Store) seenKey(text Corrected) string {
	if s.vocab.salt == "" {
		s.vocab.salt = rand.Text()
	}
	sum := sha256.Sum256([]byte(s.vocab.salt + "\x00" + text.Written + "\x00" + text.Edited))
	return string(sum[:])
}

// saw remembers the hashes of texts that Learn saw, the newest maxSeen of them.
func (s *Store) saw(keys []string) {
	s.vocab.seen = append(s.vocab.seen, keys...)
	if over := len(s.vocab.seen) - maxSeen; over > 0 {
		s.vocab.seen = slices.Delete(s.vocab.seen, 0, over)
	}
}

// errTermChanged is why a part of an undo is not put back, as undo.ErrMoved says. It names no word.
var errTermChanged = errors.New("the word has changed since")

func parseLearned(p undo.Part) (Learned, error) {
	var l Learned
	if err := json.Unmarshal(p.Data, &l); err != nil || l.After.Spell == "" {
		return Learned{}, errors.New("not the part of a learn")
	}
	return l, nil
}

// LearnedSpelling is the spelling that the part p of Learn's undo gave its term, as its way back
// (dictation.vocabulary.remove) names it.
func LearnedSpelling(p undo.Part) (string, error) {
	l, err := parseLearned(p)
	return l.After.Spell, err
}

// LearnStands is how the term of p, a part of Learn's undo, stands now: as learning left it, as it
// was before (or gone, for a new one), or changed since.
func (s *Store) LearnStands(p undo.Part) (undo.Where, string) {
	l, err := parseLearned(p)
	if err != nil {
		return undo.Moved, err.Error()
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return learnStands(s.vocab.ready.Terms(), l)
}

func learnStands(terms []dictate.Term, l Learned) (undo.Where, string) {
	i := findTerm(terms, l.After.Spell)
	if i >= 0 && sameTerm(terms[i], l.After) {
		return undo.AsLeft, ""
	}
	if l.Before == nil && i < 0 {
		return undo.AsBefore, ""
	}
	if l.Before != nil {
		if j := findTerm(terms, l.Before.Spell); j >= 0 && sameTerm(terms[j], *l.Before) && (i < 0 || i == j) {
			return undo.AsBefore, ""
		}
	}
	return undo.Moved, errTermChanged.Error()
}

// Unlearn takes back the part p of Learn's undo: the term is again all that it was, learned or not,
// and a new one is gone. Only while it stands as learning left it, and while what it was is free,
// under the store's lock; else undo.ErrMoved.
func (s *Store) Unlearn(p undo.Part) error {
	l, err := parseLearned(p)
	if err != nil {
		return fmt.Errorf("%w: %w", ErrTermInvalid, err)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.vocab.err != nil {
		return s.vocab.err
	}
	terms := slices.Clone(s.vocab.ready.Terms())
	if w, why := learnStands(terms, l); w != undo.AsLeft {
		return fmt.Errorf("%w: %s", undo.ErrMoved, why)
	}
	i := findTerm(terms, l.After.Spell)
	if l.Before == nil {
		return s.setVocabularyLocked(slices.Delete(terms, i, i+1))
	}
	before, err := cleanTerm(*l.Before)
	if err != nil {
		return fmt.Errorf("%w: %w", undo.ErrMoved, err)
	}
	terms[i] = before
	if err := check(terms, before, i); err != nil {
		return fmt.Errorf("%w: another word has its spelling or a misheard form now", undo.ErrMoved)
	}
	return s.setVocabularyLocked(terms)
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

// sameTerm reports whether a and b are the same entry: spelling, forms and whether it was learned.
func sameTerm(a, b dictate.Term) bool {
	return a.Spell == b.Spell && a.Learned == b.Learned && slices.Equal(a.Misheard, b.Misheard)
}

func spellKey(spell string) string { return strings.ToLower(cleanText(spell)) }
