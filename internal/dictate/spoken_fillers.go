package dictate

import (
	"regexp"
	"strings"
)

// filler is a hesitation as Whisper writes it, in lower case or with a sentence's capital, so
// "ER" and "UM" stay. "Ah", "oh" and "hmm" say something, and stay too.
var filler = regexp.MustCompile(`^([Uu]+h+m*|[Uu]+m+|[Ee]rm*)$`)

func (p phrase) fillerAt(i int) bool {
	if i < 0 || i >= len(p.words) || p.terms[i] != "" || !filler.MatchString(p.words[i]) {
		return false
	}
	switch p.word(i + 1) {
	case "oh", "huh": // "uh oh" is a word in two parts.
		return false
	case "and", "or": // "ums": "um and uh are fillers"
		return i+2 >= len(p.words) || !filler.MatchString(p.words[i+2])
	}
	switch p.word(i - 1) {
	case "word", "words":
		return false
	case "and", "or":
		return i < 2 || !filler.MatchString(p.words[i-2])
	}
	quoted := endsWithAny(p.gaps[i], "\"“‘'") && startsWithAny(p.gaps[i+1], "\"”’'")
	return !quoted
}

// applyFillers takes the fillers out, each with the comma or ellipsis that came with it, and
// hands a sentence's capital on to the next word. Nothing is left of a phrase of fillers. A term of
// v's, written as the user writes it, is no filler.
func applyFillers(text string, v *Vocabulary) string {
	p := newPhrase(text, v)
	removed := false
	for i := 0; i < len(p.words); {
		if !p.fillerAt(i) {
			i++
			continue
		}
		removed = true
		capital := isTitled(p.words[i]) && p.startsSentence(i)
		p.remove(i, i+1, p.gapAround(i))
		if capital && i < len(p.words) && isTitled(capitalized(p.words[i])) {
			p.words[i] = capitalized(p.words[i])
		}
	}
	if !removed {
		return text
	}
	if len(p.words) == 0 {
		// A line break is a command's, so it is still meant.
		return strings.Repeat("\n", strings.Count(p.gaps[0], "\n"))
	}
	return p.String()
}

// gapAround is what stands in place of the filler at i and the gaps beside it.
func (p phrase) gapAround(i int) string {
	left, right := p.gaps[i], p.gaps[i+1]
	rest := strings.TrimLeftFunc(right, isSpace)
	comma := strings.HasPrefix(rest, ",")
	for _, own := range []string{",", "...", "…"} {
		if after, ok := strings.CutPrefix(rest, own); ok {
			rest = strings.TrimLeftFunc(after, isSpace)
			break
		}
	}
	switch {
	case i == 0:
		return left + strings.TrimLeft(rest, " "+pauseMarks)
	case p.startsSentence(i) && startsWithAny(rest, pauseMarks):
		// "Hello. Uh. Then": the first full stop is the sentence's.
		rest = strings.TrimLeft(rest, " "+pauseMarks)
		if i == len(p.words)-1 {
			left = strings.TrimRightFunc(left, isSpace)
		}
		return left + rest
	case i == len(p.words)-1, startsWithAny(rest, pauseMarks+"\n)]}\"”’"):
		return strings.TrimRight(left, " ,") + rest
	case comma && functionWords[p.word(i-1)]:
		// "I went to, um, Paris": both commas are the filler's.
		return strings.TrimRight(left, " ,") + " " + rest
	}
	return left + rest
}

// stutters are the words nobody means to say twice in a row. The rest stay ("had had", "that
// that", "very very"), and so do small words that do meet: "log in in", "what it is is",
// "told you you", "think of of course".
var stutters = wordSet(`the a an and but or to i we they he she your our their should would could if because`)

// A comma between the two can be meant ("I want to, to be honest, leave", "nor I, I am sure"),
// so across one only these are a stutter wherever they stand,
var stuttersAcrossComma = wordSet(`the an your our their`)

// and these where a clause starts: at a sentence's start, or after one of clauseOpeners.
var (
	openingStutters = wordSet(`a and but i we they he she`)
	clauseOpeners   = wordSet(`and but so because that if when then well think`)
)

// applyStutters keeps the first of a stutter: "the the build", "I, I think", "the... The".
func applyStutters(text string, v *Vocabulary) string {
	p := newPhrase(text, v)
	for i := 0; i+1 < len(p.words); {
		if p.stutterAt(i) {
			p.remove(i+1, i+2, p.gaps[i+2])
			continue
		}
		i++
	}
	return p.String()
}

func (p phrase) stutterAt(i int) bool {
	first, next := p.words[i], p.words[i+1]
	word := strings.ToLower(first)
	if !stutters[word] || strings.ToLower(next) != word || p.terms[i] != "" || p.terms[i+1] != "" {
		return false
	}
	if first != word && first != "I" && (!isTitled(first) || !p.startsSentence(i)) {
		return false // "The A a": a name, or a letter
	}
	sameCase := next == word || next == "I"
	switch strings.TrimFunc(p.gaps[i+1], isSpace) {
	case "":
		return sameCase && p.spaced(i+1)
	case ",":
		opens := p.startsSentence(i) || p.spaced(i) && clauseOpeners[p.word(i-1)]
		return sameCase && (stuttersAcrossComma[word] || opens && openingStutters[word])
	case "...", "…":
		return sameCase || isTitled(next)
	}
	return false
}
