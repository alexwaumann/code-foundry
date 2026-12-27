package dictate

import (
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"
)

// phrase is a text as its words and what stands between them: gaps[i] comes before words[i],
// and the last gap ends the text. A word keeps the hyphens, apostrophes, dots, underscores and
// slashes inside it: "uh-huh", "don't" and "main.rs" are one word each. So is a term of the user's,
// whatever is in it.
type phrase struct {
	words, gaps []string
	// terms is, for each word that is or has one of the user's terms, that word as the user writes
	// it, else "".
	terms []string
}

func parsePhrase(text string) phrase { return newPhrase(text, nil) }

func newPhrase(text string, v *Vocabulary) phrase {
	runes := []rune(text)
	owned := v.claims(runes)
	inWord := func(i int) bool {
		return isWordRune(runes[i]) || strings.ContainsRune("-'’._/", runes[i]) &&
			i > 0 && isWordRune(runes[i-1]) && i+1 < len(runes) && isWordRune(runes[i+1])
	}
	var p phrase
	start := 0
	for i := 0; i < len(runes); {
		if !inWord(i) && (len(owned) == 0 || owned[0].start != i) {
			i++
			continue
		}
		p.gaps = append(p.gaps, string(runes[start:i]))
		start = i
		var term strings.Builder
		from := i
		for i < len(runes) {
			if len(owned) > 0 && owned[0].start == i {
				term.WriteString(string(runes[from:i]) + owned[0].written)
				i = owned[0].end
				from, owned = i, owned[1:]
			} else if inWord(i) {
				i++
			} else {
				break
			}
		}
		if term.Len() > 0 {
			term.WriteString(string(runes[from:i]))
		}
		p.words = append(p.words, string(runes[start:i]))
		p.terms = append(p.terms, term.String())
		start = i
	}
	p.gaps = append(p.gaps, string(runes[start:]))
	return p
}

func (p phrase) String() string {
	var b strings.Builder
	for i, w := range p.words {
		b.WriteString(p.gaps[i])
		b.WriteString(w)
	}
	b.WriteString(p.gaps[len(p.words)])
	return b.String()
}

// word is the word at i in lower case, as the rules compare it with theirs. "" past either end, and
// for a term, which is none of them.
func (p phrase) word(i int) string {
	if i < 0 || i >= len(p.words) || p.terms[i] != "" {
		return ""
	}
	return strings.ToLower(p.words[i])
}

// spaced reports whether only spaces stand before the word at i, on the same line.
func (p phrase) spaced(i int) bool {
	return i > 0 && i < len(p.words) && p.gaps[i] != "" && strings.TrimFunc(p.gaps[i], isSpace) == ""
}

// startsSentence reports whether the word at i starts the text, a line or a sentence.
func (p phrase) startsSentence(i int) bool {
	before := strings.TrimRight(strings.TrimRightFunc(p.gaps[i], isSpace), "\"“‘([")
	return i == 0 || endsWithAny(strings.TrimRightFunc(before, isSpace), ".!?\n")
}

// replace puts word in the place of the words from i up to end.
func (p *phrase) replace(i, end int, word string) {
	p.words = slices.Replace(p.words, i, end, word)
	p.terms = slices.Replace(p.terms, i, end, "")
	p.gaps = slices.Delete(p.gaps, i+1, end)
}

// remove takes the words from i up to end out, with gap in the place of the gaps around them.
func (p *phrase) remove(i, end int, gap string) {
	p.words = slices.Delete(p.words, i, end)
	p.terms = slices.Delete(p.terms, i, end)
	p.gaps = slices.Replace(p.gaps, i, end+1, gap)
}

func endsWithAny(s, chars string) bool {
	last, _ := utf8.DecodeLastRuneInString(s)
	return s != "" && strings.ContainsRune(chars, last)
}

func startsWithAny(s, chars string) bool {
	first, _ := utf8.DecodeRuneInString(s)
	return s != "" && strings.ContainsRune(chars, first)
}

// isTitled reports whether word has a capital first and no other: the capital may be only the
// sentence's.
func isTitled(word string) bool {
	first, size := utf8.DecodeRuneInString(word)
	return unicode.IsUpper(first) && word[size:] == strings.ToLower(word[size:])
}

func capitalized(word string) string {
	first, size := utf8.DecodeRuneInString(word)
	return string(unicode.ToUpper(first)) + word[size:]
}

func wordSet(words string) map[string]bool {
	set := map[string]bool{}
	for _, w := range strings.Fields(words) {
		set[w] = true
	}
	return set
}

// functionWords are the small words that hold a sentence together. None of them is a name in
// code, and none of them ends a clause where a comma would be meant.
var functionWords = wordSet(`
	a an the this that these those my your his her its our their
	i you he she it we they me him us them
	and or but nor so if then than because while when where which who what how why
	of to in on at by for from with without into onto as about after before between through
	is are was were be been being am do does did has have had
	can could will would shall should may might must`)

func isWordRune(r rune) bool { return unicode.IsLetter(r) || unicode.IsNumber(r) }

func wordStart(text []rune, i int) bool { return i == 0 || !isWordRune(text[i-1]) }

// isSpace is any space but a line break, which a command has put there on purpose.
func isSpace(r rune) bool { return unicode.IsSpace(r) && r != '\n' }

// wordEnd is where the whole word starting at start ends, or -1. Case does not count.
func wordEnd(text []rune, start int, word string) int {
	i := start
	for _, want := range word {
		if i >= len(text) || unicode.ToLower(text[i]) != want {
			return -1
		}
		i++
	}
	if i < len(text) && isWordRune(text[i]) {
		return -1
	}
	return i
}

// wordsEnd is wordEnd for words with spaces between them.
func wordsEnd(text []rune, start int, words []string) int {
	i := start
	for n, word := range words {
		if n > 0 {
			from := i
			for i < len(text) && unicode.IsSpace(text[i]) {
				i++
			}
			if i == from {
				return -1
			}
		}
		if i = wordEnd(text, i, word); i < 0 {
			return -1
		}
	}
	return i
}

// trimEnd drops the spaces and also from the end of out, never below floor.
func trimEnd(out []rune, floor int, also string) []rune {
	for len(out) > floor {
		if last := out[len(out)-1]; !isSpace(last) && !strings.ContainsRune(also, last) {
			break
		}
		out = out[:len(out)-1]
	}
	return out
}

// skip is the first index from i that is not a space or one of also.
func skip(text []rune, i int, also string) int {
	for i < len(text) && (isSpace(text[i]) || strings.ContainsRune(also, text[i])) {
		i++
	}
	return i
}
