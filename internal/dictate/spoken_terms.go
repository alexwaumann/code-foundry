package dictate

import (
	"slices"
	"strings"
	"unicode/utf8"

	"golang.org/x/text/unicode/norm"
)

// The user's own terms while the spoken rules work. A term can have a rule's words in it ("Camel
// Case Studio", "Dash Dash Labs", "Question Mark"), so each rule first finds where the terms stand
// in its text and takes each whole: none of its words is a command there, or a filler, and it can
// still be what a command works on.

// claim is a stretch of a text that is one of the user's terms, in runes, and written is how the
// user writes it.
type claim struct {
	start, end int
	written    string
}

type claims []claim

// claims is where v's terms stand in text, in order and apart: a term as it is written, one with
// other capitals, and a misheard form, which the vocabulary step will write as its term.
func (v *Vocabulary) claims(text []rune) claims {
	if v == nil {
		return nil
	}
	s := string(text)
	var found claims // in bytes
	for _, t := range v.terms {
		written := norm.NFC.String(t.Spell)
		for _, spell := range slices.Compact([]string{written, capitalized(written)}) {
			for start := range standings(s, spell) {
				found = append(found, claim{start, start + len(spell), written})
			}
		}
	}
	words := scanWords(s)
	for i := 0; i < len(words); {
		c, n, suffix, ok := v.match(s, words, i)
		if !ok {
			i++
			continue
		}
		start, end := words[i].start, words[i+n-1].end
		switch bare := s[start : end-len(suffix)]; {
		case !c.own:
			found = append(found, claim{start, end, s[start:end]})
		case bare == c.spell || bare == capitalized(c.spell):
			found = append(found, claim{start, end, c.spell + suffix})
		case n > 1 && !spokenPhrases[strings.Join(c.keys, " ")]:
			// In other capitals, a command's own words are the command, and one word may well be
			// the ordinary one.
			found = append(found, claim{start, end, s[start:end]})
		default:
			i++
			continue
		}
		i += n
	}
	slices.SortStableFunc(found, func(a, b claim) int {
		if a.start != b.start {
			return a.start - b.start
		}
		return b.end - a.end
	})
	out := found[:0]
	for _, c := range found {
		if n := len(out); n > 0 && c.start < out[n-1].end {
			if last := &out[n-1]; c.end > last.end {
				last.end, last.written = c.end, s[last.start:c.end]
			}
			continue
		}
		out = append(out, c)
	}
	at, runes := 0, 0
	inRunes := func(to int) int {
		runes += utf8.RuneCountInString(s[at:to])
		at = to
		return runes
	}
	for i := range out {
		out[i].start = inRunes(out[i].start)
		out[i].end = inRunes(out[i].end)
	}
	return out
}

// spokenPhrases is what the rules hear as a command, or as said twice, in more than one word.
var spokenPhrases = func() map[string]bool {
	set := map[string]bool{}
	for _, c := range spokenCommands {
		set[strings.Join(c.words, " ")] = true
	}
	for words := range spokenMarks {
		set[words[0]+" "+words[1]] = true
	}
	for _, s := range spokenSymbols {
		set[strings.Join(s.words, " ")] = true
	}
	for word := range stutters {
		set[word+" "+word] = true
	}
	return set
}()

// from is the first claim that ends after i.
func (c claims) from(i int) (claim, bool) {
	for _, one := range c {
		if one.end > i {
			return one, true
		}
	}
	return claim{}, false
}

// at is where the claim that starts at i ends.
func (c claims) at(i int) (end int, ok bool) {
	one, ok := c.from(i)
	return one.end, ok && one.start == i
}

// touch reports a claim on any of the text from start to end.
func (c claims) touch(start, end int) bool {
	one, ok := c.from(start)
	return ok && one.start < end
}

// skip is the package's skip, which goes no further than the next claim: the mark a term starts
// with (".NET") is its own.
func (c claims) skip(text []rune, i int, also string) int {
	next := skip(text, i, also)
	if one, ok := c.from(i); ok {
		next = min(next, max(one.start, i))
	}
	return next
}
