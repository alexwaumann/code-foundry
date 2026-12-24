// Package textend cuts a command's output or a terminal's text down to its end, for a thread to
// read: a whole log would fill its context, and the end is where a command says how it went.
package textend

import (
	"strconv"
	"strings"
	"unicode/utf8"
)

// What an End holds at most. A limit in lines alone would not do: one line of JSON can be a
// megabyte.
const (
	// MaxChars is about 1,000 tokens.
	MaxChars = 4000
	MaxLines = 40
	// MaxLine is how long a line can be before its middle is left out.
	MaxLine = 500
)

// End is the end of a text. Lines and Chars count all of the text, and Shown the lines of it
// that Text has.
type End struct {
	Text         string
	Lines, Chars int
	Shown        int
	// Cut: Text is not all of it.
	Cut bool
}

// Of is the end of text: its last lines, as many as the limits let through. It starts at the
// beginning of a line, since no line is longer than MaxLine once its middle is left out.
func Of(text string) End {
	text = strings.TrimRight(text, " \t\r\n")
	if text == "" {
		return End{}
	}
	e := End{Lines: strings.Count(text, "\n") + 1, Chars: utf8.RuneCountInString(text)}
	var kept []string // the last line first
	chars := 0
	for rest, more := text, true; more && len(kept) < MaxLines; {
		var line string
		if i := strings.LastIndexByte(rest, '\n'); i >= 0 {
			rest, line = rest[:i], rest[i+1:]
		} else {
			line, more = rest, false
		}
		short := shorten(line)
		n := utf8.RuneCountInString(short) + 1 // with its line break
		if chars+n > MaxChars+1 {
			break
		}
		chars += n
		e.Cut = e.Cut || short != line
		kept = append(kept, short)
	}
	e.Shown = len(kept)
	e.Cut = e.Cut || e.Shown < e.Lines
	var b strings.Builder
	for i := len(kept) - 1; i >= 0; i-- {
		b.WriteString(kept[i])
		if i > 0 {
			b.WriteByte('\n')
		}
	}
	e.Text = b.String()
	return e
}

// shorten is line without its middle when it is longer than MaxLine, saying how much is gone.
func shorten(line string) string {
	n := utf8.RuneCountInString(line)
	if n <= MaxLine {
		return line
	}
	r := []rune(line)
	// The words between count too, so that what comes out is no longer than MaxLine.
	const words = 48
	side := (MaxLine - words) / 2
	return string(r[:side]) + " … [" + Count(n-2*side) + " characters left out] … " + string(r[n-side:])
}

// Count is n with commas between the thousands.
func Count(n int) string {
	s := strconv.Itoa(n)
	for i := len(s) - 3; i > 0; i -= 3 {
		s = s[:i] + "," + s[i:]
	}
	return s
}
