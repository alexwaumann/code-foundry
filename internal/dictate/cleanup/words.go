package cleanup

import (
	"strings"
	"unicode"
	"unicode/utf8"
)

// Closing marks that may follow a word's punctuation, and opening ones before its letters.
const (
	closers = `"'”’)]}`
	openers = "\"'([{\u201c\u2018\u00ab"
)

// set is a closed list of words.
type set map[string]struct{}

// setOf is the set of the space-separated words of list.
func setOf(list string) set {
	s := set{}
	for _, w := range strings.Fields(list) {
		s[w] = struct{}{}
	}
	return s
}

func (s set) has(w string) bool {
	_, ok := s[w]
	return ok
}

// isAlpha and isAlnum are Unicode's Alphabetic, and Alphabetic or a number.
func isAlpha(r rune) bool {
	return unicode.IsLetter(r) || unicode.Is(unicode.Nl, r) || unicode.Is(unicode.Other_Alphabetic, r)
}

func isAlnum(r rune) bool { return isAlpha(r) || unicode.IsNumber(r) }

func isDigit(r rune) bool { return r >= '0' && r <= '9' }

func isASCIILetter(r rune) bool { return r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' }

// all reports whether f holds for every rune of s (true for "").
func all(s string, f func(rune) bool) bool {
	return strings.IndexFunc(s, func(r rune) bool { return !f(r) }) < 0
}

func allDigits(s string) bool { return s != "" && all(s, isDigit) }

func hasNumber(s string) bool { return strings.IndexFunc(s, unicode.IsNumber) >= 0 }

func firstRune(s string) (rune, bool) {
	r, n := utf8.DecodeRuneInString(s)
	return r, n > 0
}

func lastRune(s string) (rune, bool) {
	r, n := utf8.DecodeLastRuneInString(s)
	return r, n > 0
}

// endsInWord reports whether s ends with a letter, a number or one of also.
func endsInWord(s, also string) bool {
	r, ok := lastRune(s)
	return ok && (isAlnum(r) || strings.ContainsRune(also, r))
}

func endsWithAny(s, chars string) bool {
	r, ok := lastRune(s)
	return ok && strings.ContainsRune(chars, r)
}

func startsWithAny(s, chars string) bool {
	r, ok := firstRune(s)
	return ok && strings.ContainsRune(chars, r)
}

func startsUpper(word string) bool {
	r, ok := firstRune(strings.TrimLeft(word, openers))
	return ok && unicode.IsUpper(r)
}

// hasInnerUpper reports a capital right after a small letter, as in useState.
func hasInnerUpper(word string) bool {
	var before rune
	for _, r := range word {
		if unicode.IsLower(before) && unicode.IsUpper(r) {
			return true
		}
		before = r
	}
	return false
}

// core is a word without the quotes and brackets around it and the punctuation after it.
func core(word string) string {
	return strings.TrimRight(strings.Trim(word, "\"'()[]{}\u201c\u201d\u2018\u2019`"), ",.?!;:")
}

// norm is a word as the grammars compare it: its core in lower case.
func norm(word string) string { return strings.ToLower(core(word)) }

// normStraight is norm with the typographic apostrophe written straight.
func normStraight(word string) string { return strings.ReplaceAll(norm(word), "’", "'") }

// norms is norm of each word, without those of which nothing is left.
func norms(words []string) []string {
	out := make([]string, 0, len(words))
	for _, w := range words {
		if n := norm(w); n != "" {
			out = append(out, n)
		}
	}
	return out
}

// wordAt is words[i], or "" outside it.
func wordAt(words []string, i int) string {
	if i < 0 || i >= len(words) {
		return ""
	}
	return words[i]
}
