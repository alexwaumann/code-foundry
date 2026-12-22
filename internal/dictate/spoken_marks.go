package dictate

import "strings"

// spokenMarks are the marks that end a sentence, by their two words.
var spokenMarks = map[[2]string]string{
	{"question", "mark"}:     "?",
	{"exclamation", "mark"}:  "!",
	{"exclamation", "point"}: "!",
}

const (
	sentenceMarks = ".?!…"
	pauseMarks    = ",;:" + sentenceMarks
)

// A mark is talked about rather than dictated ("put a question mark after the title") when one
// of these stands before it with no punctuation between,
var beforeNamedMark = wordSet(`
	a an the this that these those my your his her its our their no any each every another one two three
	and or of with by like as add put use type insert remove delete escape press missing
	big huge large small little giant single double extra trailing leading final literal red inverted`)

// or one of these after it.
var afterNamedMark = wordSet(`
	and or after at before in is on over was means
	button character emoji icon key operator sign symbol`)

// applyMarks writes "question mark" and "exclamation mark" (or "point") as the mark. Whisper
// has often written one of its own by then ("Is it done? Question mark."), so the punctuation
// on both sides goes, and the next word starts a sentence.
func applyMarks(text string) string {
	p := parsePhrase(text)
	for i := 0; i < len(p.words); i++ {
		if !p.dictatedMark(i) {
			continue
		}
		var marks strings.Builder
		end := i
		for ; end == i || p.markAt(end) != ""; end += 2 {
			marks.WriteString(p.markAt(end))
			if strings.Trim(p.gaps[end+2], " "+pauseMarks) != "" {
				end += 2
				break
			}
		}
		before, after := p.gaps[i], p.gaps[end]
		rest := strings.TrimLeft(after, " "+pauseMarks)
		closes := startsWithAny(rest, "\n)]}”") || strings.HasPrefix(rest, `" `)
		if end < len(p.words) && !closes {
			rest = " " + rest
			if isTitled(capitalized(p.words[end])) {
				p.words[end] = capitalized(p.words[end])
			}
		}
		p.gaps[i] = strings.TrimRight(before, " "+pauseMarks) + marks.String() + rest
		p.gaps = append(p.gaps[:i+1], p.gaps[end+1:]...)
		p.words = append(p.words[:i], p.words[end:]...)
		i--
	}
	return p.String()
}

// markAt is the mark whose words start at i, or "".
func (p phrase) markAt(i int) string {
	if !p.spaced(i + 1) {
		return ""
	}
	return spokenMarks[[2]string{p.word(i), p.word(i + 1)}]
}

func (p phrase) dictatedMark(i int) bool {
	if p.markAt(i) == "" {
		return false
	}
	paused := strings.ContainsAny(p.gaps[i], pauseMarks)
	quoted := endsWithAny(p.gaps[i], `"“`) && startsWithAny(p.gaps[i+2], `"”`)
	if quoted || !paused && beforeNamedMark[p.word(i-1)] {
		return false
	}
	next := p.word(i + 2)
	if p.spaced(i+2) && afterNamedMark[next] {
		return false
	}
	// "a comma, question mark, and a full stop" lists it.
	return !(paused && strings.Contains(p.gaps[i+2], ",") && (next == "and" || next == "or"))
}

// dropRepeatedMark is text without the mark it starts with when before ends in the same one:
// after a pause "question mark" is a phrase of its own, and Whisper has already written
// "Is it done?".
func dropRepeatedMark(text, before string) string {
	before = strings.TrimSpace(before)
	if text == "" || !strings.ContainsAny(text[:1], "?!") || !strings.HasSuffix(before, text[:1]) {
		return text
	}
	return strings.TrimLeftFunc(text[1:], isSpace)
}
