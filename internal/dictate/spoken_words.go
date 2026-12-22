package dictate

import (
	"strings"
	"unicode"
)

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
