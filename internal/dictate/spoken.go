package dictate

import (
	"context"
	"strings"
	"time"

	"golang.org/x/text/unicode/norm"
)

// This file is the order in which a phrase's text is worked on after Whisper; each step has a
// file of its own. The English word lists and most of the rules are ported from Hex
// (spoken_formatting.rs, spoken_symbols.rs, filler_words.rs, repeats.rs and
// cleanup/v2/itn/code.rs; MIT, see gui/frontend/public/HEX-LICENSE.md).

// Spoken says which steps the settings ask for.
type Spoken struct {
	// CleanUp is dictation.clean_up: no "um" and no "the the", and spoken code is code.
	CleanUp bool
	// Formatting is dictation.spoken_formatting: "new line" is a line break and "question
	// mark" is one.
	Formatting bool
	// Symbols is dictation.spoken_symbols: "my underscore variable" is my_variable.
	Symbols bool
}

// CleanUpModel is the clean-up model: it returns phrase as it should be written, with the words of
// terms, which are the user's own, neither dropped nor rewritten. ok is false
// when it has no answer (not downloaded, failed, too slow) and the text goes on without it. It
// must return once ctx is done.
type CleanUpModel func(ctx context.Context, phrase string, terms []string) (cleaned string, ok bool)

// CleanUpWait bounds the clean-up model's time on one phrase. It takes 5 ms, and 80 ms at most
// of 4,000 measured.
const CleanUpWait = 250 * time.Millisecond

// Pipeline is what happens to a phrase between Whisper and whoever reads it. The engine is not
// told, so the prompt it primes Whisper with stays what was really said.
type Pipeline struct {
	Spoken
	// Vocabulary is the user's word list. Its misheard forms are replaced whatever Spoken says,
	// and every step leaves its terms whole, though they may have the words of a command
	// (spoken_terms.go). May be nil.
	Vocabulary *Vocabulary
	// Model may be nil.
	Model CleanUpModel
}

// textSteps run in this order, each on what the one before it left:
//
//  1. formatting: its commands are words the user means as commands, so they are gone before a
//     step that would read them as prose, and a line break or a quotation mark ends whatever a
//     later step is reading.
//  2. fillers: an "um" would stand between the words the later steps look for.
//  3. vocabulary: a misheard term gets its spelling, for the steps after it to keep.
//  4. code: the spoken code that needs no model. Before the model, which writes some of it half
//     ("git push --force- with dash lease") and leaves what is code already.
//  5. model: the rest, which takes a guess: restarts, e-mail addresses, links, numbers.
//  6. symbols: every "slash" and "comma" still a word, so it is last.
var textSteps = []textStep{
	{"formatting", func(p Pipeline) bool { return p.Formatting }, rule(applyFormattingAndMarks)},
	{"fillers", func(p Pipeline) bool { return p.CleanUp }, applyCleaning},
	{"vocabulary", func(p Pipeline) bool { return p.Vocabulary != nil }, applyVocabulary},
	{"code", func(p Pipeline) bool { return p.CleanUp }, rule(applyCode)},
	{"model", func(p Pipeline) bool { return p.CleanUp && p.Model != nil }, applyModel},
	{"symbols", func(p Pipeline) bool { return p.Symbols }, rule(applySymbols)},
}

type textStep struct {
	name  string
	on    func(Pipeline) bool
	apply func(ctx context.Context, p Pipeline, text string) string
}

func rule(apply func(string, *Vocabulary) string) func(context.Context, Pipeline, string) string {
	return func(_ context.Context, p Pipeline, text string) string { return apply(text, p.Vocabulary) }
}

func applyFormattingAndMarks(text string, v *Vocabulary) string {
	return applyMarks(applyFormatting(text, v), v)
}

func applyCleaning(_ context.Context, p Pipeline, text string) string {
	return applyStutters(applyFillers(text, p.Vocabulary), p.Vocabulary)
}

func applyVocabulary(_ context.Context, p Pipeline, text string) string {
	return p.Vocabulary.Apply(text)
}

func applyModel(ctx context.Context, p Pipeline, text string) string {
	ctx, cancel := context.WithTimeout(ctx, CleanUpWait)
	defer cancel()
	if cleaned, ok := p.Model(ctx, text, p.Vocabulary.In(text)); ok {
		return keepStart(text, cleaned)
	}
	return text
}

// keepStart takes back the capital the model gave a line's first word. Whisper has heard the
// phrase before, so it knows whether this one goes on with that sentence; the model has not, and
// starts every phrase as a sentence.
func keepStart(said, cleaned string) string {
	from, to := strings.Split(said, "\n"), strings.Split(cleaned, "\n")
	if len(from) != len(to) {
		return cleaned
	}
	for i := range to {
		was, is := parsePhrase(from[i]), parsePhrase(to[i])
		if len(was.words) > 0 && len(is.words) > 0 && is.words[0] == capitalized(was.words[0]) {
			is.words[0] = was.words[0]
			to[i] = is.String()
		}
	}
	return strings.Join(to, "\n")
}

// Apply is said as it should be written, "" when nothing of it should be. A phrase is the only
// text a step sees, so "quote" and its "unquote" must fall in the same one. before is what the
// session's phrase before it was written as.
func (p Pipeline) Apply(ctx context.Context, said, before string) string {
	text := said
	if p.Vocabulary != nil {
		text = norm.NFC.String(text) // as its terms are compared, in every step
	}
	for _, s := range textSteps {
		if text != "" && s.on(p) {
			text = s.apply(ctx, p, text)
		}
	}
	if p.Formatting {
		text = dropRepeatedMark(text, before)
	}
	return text
}
