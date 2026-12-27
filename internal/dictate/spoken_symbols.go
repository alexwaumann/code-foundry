package dictate

import "strings"

// join says which neighbour a symbol attaches to.
type join int

const (
	joinNext     join = iota // the next word: "#release"
	joinBoth                 // both words: "my_variable"
	joinPrevious             // the previous word, with one space after: "done, thanks"
)

var spokenSymbols = []struct {
	words  []string
	symbol rune
	join   join
}{
	{[]string{"hashtag"}, '#', joinNext},
	{[]string{"hash", "sign"}, '#', joinNext},
	{[]string{"at", "sign"}, '@', joinNext},
	{[]string{"underscore"}, '_', joinBoth},
	{[]string{"hyphen"}, '-', joinBoth},
	{[]string{"slash"}, '/', joinBoth},
	{[]string{"comma"}, ',', joinPrevious},
	{[]string{"semicolon"}, ';', joinPrevious},
	{[]string{"colon"}, ':', joinPrevious},
}

func applySymbols(transcript string, v *Vocabulary) string {
	text := []rune(transcript)
	own := v.claims(text)
	out := make([]rune, 0, len(text))
	// Where the last symbol or term written ends, so trimming never removes it.
	floor := 0
	for i := 0; i < len(text); {
		if end, ok := own.at(i); ok {
			out = append(out, text[i:end]...)
			i, floor = end, len(out)
			continue
		}
		if wordStart(text, i) {
			if next, ok := writeSymbol(text, i, own, &out, &floor); ok {
				i = next
				continue
			}
		}
		out = append(out, text[i])
		i++
	}
	return string(out)
}

// writeSymbol writes the symbol whose words start at i, if there is one, and returns where
// the text goes on. The commas, periods and spaces around it go with it.
func writeSymbol(text []rune, i int, own claims, out *[]rune, floor *int) (int, bool) {
	for _, s := range spokenSymbols {
		end := wordsEnd(text, i, s.words)
		if end < 0 || own.touch(i, end) {
			continue
		}
		if s.join != joinNext {
			*out = trimEnd(*out, *floor, ",")
		}
		*out = append(*out, s.symbol)
		*floor = len(*out)
		next := own.skip(text, end, ",.")
		if s.join == joinPrevious && next < len(text) &&
			(!strings.ContainsRune("\n,.;:!?)]\"", text[next]) || own.touch(next, next+1)) {
			*out = append(*out, ' ')
		}
		return next, true
	}
	return 0, false
}
