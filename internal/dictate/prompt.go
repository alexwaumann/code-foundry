package dictate

import (
	"slices"
	"strings"
	"unicode"
)

// What Whisper is told before a phrase: the project's names, the user's terms, then the end of the
// phrase before. The order is by weight, because the nearer a word stands to the audio the more it
// counts, and because Whisper drops the front of a prompt over its 224 tokens. The numbers here
// were measured (docs/notes/dictation-vocabulary.md).

const (
	// PromptTail is how much of the previous phrase primes the next one.
	PromptTail = 200
	// promptWords bounds the list of words before it: with PromptTail about 200 tokens when all
	// of them are names Whisper has to spell out.
	promptWords = 400
	// One mention hardly counts, so the user's terms are said twice where there is room, and up to
	// maxRounds times until there are minMentions of them.
	minRounds   = 2
	maxRounds   = 4
	minMentions = 8
)

// primer keeps a session's prompt.
type primer struct {
	vocab *Vocabulary
	// list is the words, ready for the prompt, and words the ones it has (normalized).
	list  string
	words map[string]bool
	tail  string
}

func newPrimer(terms []Term) *primer {
	p := &primer{vocab: NewVocabulary(terms)}
	p.setNames(nil)
	return p
}

// setNames puts the project's names, the best first, in what the user's terms leave of the list.
func (p *primer) setNames(names []string) {
	room := promptWords
	taken := map[string]bool{}
	fit := func(w string) bool {
		key := strings.ToLower(w)
		if w == "" || taken[key] || len(w)+2 > room {
			return false
		}
		taken[key] = true
		room -= len(w) + 2
		return true
	}
	// Both lists are filled from their best end, and then turned around: the best one last.
	var terms, others []string
	for _, t := range slices.Backward(p.vocab.Terms()) {
		if fit(t.Spell) {
			terms = append(terms, t.Spell)
		}
	}
	rounds := 1
	if once := promptWords - room; once > 0 {
		for (rounds < minRounds || rounds < maxRounds && rounds*len(terms) < minMentions) && once <= room {
			rounds++
			room -= once
		}
	}
	for _, n := range names {
		if fit(n) {
			others = append(others, n)
		}
	}
	slices.Reverse(terms)
	slices.Reverse(others)
	list := append(others, slices.Repeat(terms, rounds)...)
	p.list, p.words = "", map[string]bool{}
	if len(list) > 0 {
		// Without the full stop Whisper leaves out its own marks.
		p.list = strings.Join(list, ", ") + "."
		for _, w := range promptFields(p.list) {
			p.words[w] = true
		}
	}
}

// prompt is what to prime the next phrase with, "" for nothing.
func (p *primer) prompt() string { return strings.TrimSpace(p.list + " " + p.tail) }

// heard makes text the phrase before the next one. Its terms are written right first: one misheard
// there would teach Whisper its own mistake, which counts for more than the whole list.
func (p *primer) heard(text string) { p.tail = promptTail(p.vocab.Apply(text), PromptTail) }

// echoes reports whether raw, which Whisper wrote with the prompt, may be the prompt given back, as
// it does when nobody speaks: nothing but words of the list, a piece of the prompt, or a loop.
func (p *primer) echoes(raw, text string) bool {
	words := promptFields(text)
	if len(words) == 0 || p.prompt() == "" {
		return false
	}
	if len(p.words) > 0 && !slices.ContainsFunc(words, func(w string) bool { return !p.words[w] }) {
		return true
	}
	within := func(words, in []string) bool {
		return strings.Contains(" "+strings.Join(in, " ")+" ", " "+strings.Join(words, " ")+" ")
	}
	return len(words) >= 3 && within(words, promptFields(p.prompt())) || len(promptFields(raw)) > len(words)
}

// unlessEchoed is what to take of a phrase that echoes: primed, when plain, which is the same audio
// without the prompt, has about as much to say.
func unlessEchoed(primed, plain string) string {
	if countLetters(plain)*2 < countLetters(primed) {
		return plain
	}
	return primed
}

// promptFields are the words of text without their case and marks.
func promptFields(text string) []string {
	return strings.FieldsFunc(strings.ToLower(text), func(r rune) bool {
		return !unicode.IsLetter(r) && !unicode.IsDigit(r) && !isApostrophe(r)
	})
}

func countLetters(s string) int {
	n := 0
	for _, r := range s {
		if isWordRune(r) {
			n++
		}
	}
	return n
}
