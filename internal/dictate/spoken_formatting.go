package dictate

import "strings"

// command is what a formatting phrase does.
type command int

const (
	commandLine command = iota
	commandParagraph
	commandOpenQuote
	commandCloseQuote
)

var spokenCommands = []struct {
	words   []string
	command command
}{
	{[]string{"new", "paragraph"}, commandParagraph},
	{[]string{"new", "line"}, commandLine},
	{[]string{"line", "break"}, commandLine},
	{[]string{"open", "quote"}, commandOpenQuote},
	{[]string{"close", "quote"}, commandCloseQuote},
}

func applyFormatting(transcript string, v *Vocabulary) string {
	text := []rune(transcript)
	own := v.claims(text)
	out := make([]rune, 0, len(text))
	// Where the "unquote" closing an open "quote" starts; -1 when none is open.
	unquote := -1
	// Where the last term written ends, so trimming never takes a mark of its own.
	floor := 0
	for i := 0; i < len(text); {
		if end, ok := own.at(i); ok {
			out = append(out, text[i:end]...)
			i, floor = end, len(out)
			continue
		}
		if i == unquote {
			unquote = -1
			i = writeCommand(text, wordEnd(text, i, "unquote"), commandCloseQuote, own, &out, floor)
			continue
		}
		if wordStart(text, i) {
			if end, c, ok := commandAt(text, i, own); ok {
				i = writeCommand(text, end, c, own, &out, floor)
				continue
			}
			if end := wordEnd(text, i, "quote"); end >= 0 && unquote < 0 {
				if at := unquoteAfter(text, end, own); at >= 0 {
					unquote = at
					i = writeCommand(text, end, commandOpenQuote, own, &out, floor)
					continue
				}
			}
		}
		out = append(out, text[i])
		i++
	}
	return string(out)
}

// beforeNamedCommand are the words after which a command is talked about, not given: "it starts
// a new line". A quote can end on any of them, so "close quote" is always given.
var beforeNamedCommand = wordSet(`a an the this that these those another any some every each no new blank empty trailing`)

func commandAt(text []rune, i int, own claims) (end int, c command, ok bool) {
	for _, s := range spokenCommands {
		if end := wordsEnd(text, i, s.words); end >= 0 && !own.touch(i, end) {
			if s.command != commandCloseQuote && beforeNamedCommand[wordBefore(text, i, own)] {
				continue
			}
			return end, s.command, true
		}
	}
	return 0, 0, false
}

// wordBefore is the word that only spaces part from i, in lower case, or "", as for a term.
func wordBefore(text []rune, i int, own claims) string {
	end := i
	for end > 0 && isSpace(text[end-1]) {
		end--
	}
	start := end
	for start > 0 && isWordRune(text[start-1]) {
		start--
	}
	if own.touch(start, end) {
		return ""
	}
	return strings.ToLower(string(text[start:end]))
}

// unquoteAfter is where the first whole-word "unquote" after from starts when some words
// come between, else -1: "quote unquote experts" is a figure of speech, not a quote.
func unquoteAfter(text []rune, from int, own claims) int {
	words := false
	for i := from; i < len(text); i++ {
		if end, ok := own.at(i); ok {
			words, i = true, end-1
			continue
		}
		if wordStart(text, i) && wordEnd(text, i, "unquote") >= 0 {
			if words {
				return i
			}
			return -1
		}
		words = words || isWordRune(text[i])
	}
	return -1
}

// writeCommand writes c, whose words end at end, and returns where the text goes on. It trims
// nothing before floor.
func writeCommand(text []rune, end int, c command, own claims, out *[]rune, floor int) int {
	switch c {
	case commandLine, commandParagraph:
		*out = trimEnd(*out, floor, ",;")
		*out = append(*out, '\n')
		if c == commandParagraph {
			*out = append(*out, '\n')
		}
		return own.skip(text, end, ",.;:")
	case commandOpenQuote:
		*out = trimEnd(*out, floor, "")
		if n := len(*out); n > 0 && !strings.ContainsRune("\n([\"", (*out)[n-1]) {
			*out = append(*out, ' ')
		}
		*out = append(*out, '"')
		return own.skip(text, end, ",.")
	default:
		*out = trimEnd(*out, floor, ",")
		*out = append(*out, '"')
		next := skip(text, end, "")
		if next < len(text) && (isWordRune(text[next]) || own.touch(next, next+1)) {
			*out = append(*out, ' ')
		}
		return next
	}
}
