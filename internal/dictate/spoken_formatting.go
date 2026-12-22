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

func applyFormatting(transcript string) string {
	text := []rune(transcript)
	out := make([]rune, 0, len(text))
	// Where the "unquote" closing an open "quote" starts; -1 when none is open.
	unquote := -1
	for i := 0; i < len(text); {
		if i == unquote {
			unquote = -1
			i = writeCommand(text, wordEnd(text, i, "unquote"), commandCloseQuote, &out)
			continue
		}
		if wordStart(text, i) {
			if end, c, ok := commandAt(text, i); ok {
				i = writeCommand(text, end, c, &out)
				continue
			}
			if end := wordEnd(text, i, "quote"); end >= 0 && unquote < 0 {
				if at := unquoteAfter(text, end); at >= 0 {
					unquote = at
					i = writeCommand(text, end, commandOpenQuote, &out)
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

func commandAt(text []rune, i int) (end int, c command, ok bool) {
	for _, s := range spokenCommands {
		if end := wordsEnd(text, i, s.words); end >= 0 {
			if s.command != commandCloseQuote && beforeNamedCommand[wordBefore(text, i)] {
				continue
			}
			return end, s.command, true
		}
	}
	return 0, 0, false
}

// wordBefore is the word that only spaces part from i, in lower case, or "".
func wordBefore(text []rune, i int) string {
	end := i
	for end > 0 && isSpace(text[end-1]) {
		end--
	}
	start := end
	for start > 0 && isWordRune(text[start-1]) {
		start--
	}
	return strings.ToLower(string(text[start:end]))
}

// unquoteAfter is where the first whole-word "unquote" after from starts when some words
// come between, else -1: "quote unquote experts" is a figure of speech, not a quote.
func unquoteAfter(text []rune, from int) int {
	words := false
	for i := from; i < len(text); i++ {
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

// writeCommand writes c, whose words end at end, and returns where the text goes on.
func writeCommand(text []rune, end int, c command, out *[]rune) int {
	switch c {
	case commandLine, commandParagraph:
		*out = trimEnd(*out, 0, ",;")
		*out = append(*out, '\n')
		if c == commandParagraph {
			*out = append(*out, '\n')
		}
		return skip(text, end, ",.;:")
	case commandOpenQuote:
		*out = trimEnd(*out, 0, "")
		if n := len(*out); n > 0 && !strings.ContainsRune("\n([\"", (*out)[n-1]) {
			*out = append(*out, ' ')
		}
		*out = append(*out, '"')
		return skip(text, end, ",.")
	default:
		*out = trimEnd(*out, 0, ",")
		*out = append(*out, '"')
		next := skip(text, end, "")
		if next < len(text) && isWordRune(text[next]) {
			*out = append(*out, ' ')
		}
		return next
	}
}
