package dictate

import (
	"iter"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"golang.org/x/text/unicode/norm"
)

// Term is an entry of the user's word list. The daemon stores it and the engine is given it, so
// it has the JSON of both.
type Term struct {
	// Spell is how the user writes it, "kubectl" or "Anika Kowalczyk".
	Spell string `json:"spell"`
	// Misheard is what is written as Spell wherever it stands as whole words.
	Misheard []string `json:"misheard,omitempty"`
	// Learned marks a term that came from a correction, not from the user's own hand.
	Learned bool `json:"learned,omitempty"`
}

// Vocabulary is a word list ready to use. Nil has no words.
//
// Matching whole words with either a space or a hyphen between them, and leaving paths, links and
// identifiers alone, is ported from Hex (dictionary.rs; MIT, see
// gui/frontend/public/HEX-LICENSE.md).
type Vocabulary struct {
	terms []Term
	// byFirst has what can start with a word (its key), the longest first.
	byFirst map[string][]candidate
}

// candidate is one text to look for: a term as it is written, or a misheard form of it.
type candidate struct {
	keys []string
	// gaps are what a term has between its own words; nil for a misheard form, where a space
	// and a hyphen are the same.
	gaps  []string
	spell string
	own   bool
}

// NewVocabulary compiles terms. Entries it cannot use are ignored.
func NewVocabulary(terms []Term) *Vocabulary {
	if len(terms) == 0 {
		return nil
	}
	v := &Vocabulary{terms: slices.Clone(terms), byFirst: map[string][]candidate{}}
	add := func(text, spell string, own bool) {
		words := scanWords(text)
		if len(words) == 0 {
			return
		}
		c := candidate{spell: spell, own: own}
		for i, w := range words {
			c.keys = append(c.keys, w.key)
			if own && i > 0 {
				c.gaps = append(c.gaps, text[words[i-1].end:w.start])
			}
		}
		if own && (words[0].start > 0 || words[len(words)-1].end < len(text)) {
			return // "C++": the word alone is not the term
		}
		v.byFirst[c.keys[0]] = append(v.byFirst[c.keys[0]], c)
	}
	for _, t := range terms {
		spell := norm.NFC.String(t.Spell)
		add(spell, spell, true)
		for _, m := range t.Misheard {
			add(norm.NFC.String(m), spell, false)
		}
	}
	for _, cs := range v.byFirst {
		slices.SortStableFunc(cs, func(a, b candidate) int {
			if d := len(b.keys) - len(a.keys); d != 0 {
				return d
			}
			// A term as it is written wins over another's misheard form.
			switch {
			case a.own == b.own:
				return 0
			case a.own:
				return -1
			}
			return 1
		})
	}
	return v
}

// word is a run of letters and digits with the apostrophes inside it.
type word struct {
	start, end int // bytes
	key        string
}

// wordKey is a word as words are compared: in lower case and without apostrophes, so "whale's"
// is "whales".
func wordKey(w string) string {
	return strings.Map(func(r rune) rune {
		if isApostrophe(r) {
			return -1
		}
		return unicode.ToLower(r)
	}, w)
}

func isApostrophe(r rune) bool { return r == '\'' || r == '’' }

func scanWords(text string) []word {
	var out []word
	start := -1
	for at, r := range text {
		inside := isWordRune(r) || unicode.IsMark(r)
		if start >= 0 && isApostrophe(r) {
			next, _ := utf8.DecodeRuneInString(text[at+utf8.RuneLen(r):])
			inside = isWordRune(next)
		}
		switch {
		case inside && start < 0:
			start = at
		case !inside && start >= 0:
			out = append(out, word{start: start, end: at, key: wordKey(text[start:at])})
			start = -1
		}
	}
	if start >= 0 {
		out = append(out, word{start: start, end: len(text), key: wordKey(text[start:])})
	}
	return out
}

// Terms is the list as it was given.
func (v *Vocabulary) Terms() []Term {
	if v == nil {
		return nil
	}
	return v.terms
}

// In is the spellings that stand in text as whole words, for a step that should leave them alone.
// The ordinary word a name is spelled like ("ten", for Ten) is not one.
func (v *Vocabulary) In(text string) []string {
	if v == nil {
		return nil
	}
	text = norm.NFC.String(text)
	var out []string
	for _, t := range v.terms {
		if spell := norm.NFC.String(t.Spell); standsIn(text, spell) || standsIn(text, capitalized(spell)) {
			out = append(out, t.Spell)
		}
	}
	return out
}

func standsIn(text, spell string) bool {
	for range standings(text, spell) {
		return true
	}
	return false
}

// standings is where spell stands in text as whole words.
func standings(text, spell string) iter.Seq[int] {
	return func(yield func(int) bool) {
		for from := 0; spell != ""; {
			i := strings.Index(text[from:], spell)
			if i < 0 {
				return
			}
			start, end := from+i, from+i+len(spell)
			before, _ := utf8.DecodeLastRuneInString(text[:start])
			after, _ := utf8.DecodeRuneInString(text[end:])
			if !isWordRune(before) && !isWordRune(after) && !yield(start) {
				return
			}
			from = end
		}
	}
}

// Apply writes the terms in text the user's way: a misheard form becomes its term, and a term
// Whisper wrote with other capitals gets its own. Words inside a path, a link or an identifier
// are left alone.
func (v *Vocabulary) Apply(text string) string {
	if v == nil {
		return text
	}
	text = norm.NFC.String(text)
	words := scanWords(text)
	var b strings.Builder
	done := 0
	for i := 0; i < len(words); {
		c, n, suffix, ok := v.match(text, words, i)
		if !ok {
			i++
			continue
		}
		start, end := words[i].start, words[i+n-1].end
		b.WriteString(text[done:start])
		switch heard := text[start:end]; {
		case c.own:
			b.WriteString(ownCase(c.spell, strings.TrimSuffix(heard, suffix), startsSentence(text[:start])) + suffix)
		case strings.EqualFold(suffix, "s") && strings.HasSuffix(strings.ToLower(c.spell), "s"):
			b.WriteString(c.spell)
		default:
			b.WriteString(c.spell + suffix)
		}
		done = end
		i += n
	}
	b.WriteString(text[done:])
	return b.String()
}

// match is the longest candidate that starts with the word at i: how many words it takes, and the
// "'s" or "s" that the last of them has over it.
func (v *Vocabulary) match(text string, words []word, i int) (c candidate, n int, suffix string, ok bool) {
	try := func(cs []candidate) {
		for _, cand := range cs {
			if len(cand.keys) <= n || i+len(cand.keys) > len(words) {
				continue
			}
			if s, fits := cand.fits(text, words[i:i+len(cand.keys)]); fits {
				c, n, suffix, ok = cand, len(cand.keys), s, true
			}
		}
	}
	try(v.byFirst[words[i].key])
	if s, bare, has := cutSuffix(text[words[i].start:words[i].end]); has && s != "" {
		try(v.byFirst[wordKey(bare)])
	}
	return c, n, suffix, ok
}

// cutSuffix takes a possessive or a plural s off a word.
func cutSuffix(w string) (suffix, bare string, ok bool) {
	r := []rune(w)
	n := len(r)
	if n < 2 || unicode.ToLower(r[n-1]) != 's' {
		return "", w, false
	}
	if isApostrophe(r[n-2]) {
		return string(r[n-2:]), string(r[:n-2]), true
	}
	return string(r[n-1:]), string(r[:n-1]), true
}

// minPlural is how long a word must be for an s after it to be its plural: "as" is not two "a"s.
const minPlural = 4

func (c candidate) fits(text string, words []word) (suffix string, ok bool) {
	last := len(words) - 1
	for i, w := range words {
		if i > 0 {
			gap := text[words[i-1].end:w.start]
			if c.own && gap != c.gaps[i-1] || !c.own && !joins(gap) {
				return "", false
			}
		}
		if w.key == c.keys[i] {
			continue
		}
		s, bare, has := cutSuffix(text[w.start:w.end])
		plural := len(s) == 1
		if i != last || !has || wordKey(bare) != c.keys[i] ||
			plural && (len(c.keys[i]) < minPlural || strings.HasSuffix(c.keys[i], "s")) {
			return "", false
		}
		suffix = s
	}
	if insideName(text, words[0].start, words[last].end) {
		return "", false
	}
	return suffix, true
}

// joins reports a gap that people hear as none: spaces, or one hyphen.
func joins(gap string) bool {
	return gap == "-" || gap != "" && strings.TrimFunc(gap, isSpace) == ""
}

// insideName reports whether what stands around the words makes them part of a path, a link, an
// address, a flag or an identifier.
func insideName(text string, start, end int) bool {
	before, after := []rune(text[:start]), []rune(text[end:])
	if n := len(before); n > 0 {
		switch before[n-1] {
		case '_', '/', '\\', '@', '$', '#':
			return true
		case '.':
			return n == 1 || before[n-2] != '.' // "...", which only trails off
		case '-':
			if n == 1 || !isWordRune(before[n-2]) {
				return true // "--work-tree"
			}
		}
	}
	if len(after) > 0 {
		switch after[0] {
		case '_', '/', '\\', '@':
			return true
		case '.', ':':
			return len(after) > 1 && (isWordRune(after[1]) || after[1] == '/' || after[1] == ':')
		}
	}
	return false
}

// TermKey is text as terms are compared: two with the same key are heard as the same words. "" when
// it has no words.
func TermKey(text string) string {
	words := scanWords(norm.NFC.String(text))
	keys := make([]string, len(words))
	for i, w := range words {
		keys[i] = w.key
	}
	return strings.Join(keys, " ")
}

func startsSentence(before string) bool {
	before = strings.TrimRight(strings.TrimRightFunc(before, isSpace), "\"“‘([")
	return before == "" || endsWithAny(strings.TrimRightFunc(before, isSpace), ".!?\n")
}

// ownCase is a term Whisper got right but for its capitals. What it wrote stays where it may well
// be the ordinary word ("whales", "it") or only has the sentence's capital.
func ownCase(spell, heard string, starts bool) string {
	lower := strings.ToLower(heard)
	switch {
	case heard == spell:
	case heard != lower && !isTitled(heard):
		return spell
	case functionWords[lower]:
	case heard == lower && isTitled(spell):
	case starts && spell == lower:
	default:
		return spell
	}
	return heard
}
