package dictate

// This file is the order in which a phrase's text is worked on after Whisper; each step has a
// file of its own (docs/notes/dictation-spoken-text.md). The English word lists and most of
// the rules are ported from Hex (spoken_formatting.rs and spoken_symbols.rs; MIT, see gui/frontend/public/HEX-LICENSE.md).

// Spoken says which steps the settings ask for.
type Spoken struct {
	// Formatting is dictation.spoken_formatting: "new line" is a line break.
	Formatting bool
	// Symbols is dictation.spoken_symbols: "my underscore variable" is my_variable.
	Symbols bool
}

// Pipeline is what happens to a phrase between Whisper and whoever reads it. The engine is not
// told, so the prompt it primes Whisper with stays what was really said.
type Pipeline struct {
	Spoken
}

// textSteps run in this order, each on what the one before it left. Formatting goes first: a
// symbol's rules know a line break that is already there.
var textSteps = []textStep{
	{"formatting", func(p Pipeline) bool { return p.Formatting }, applyFormatting},
	{"symbols", func(p Pipeline) bool { return p.Symbols }, applySymbols},
}

type textStep struct {
	name  string
	on    func(Pipeline) bool
	apply func(text string) string
}

// Apply is said as it should be written, "" when nothing of it should be. A phrase is the only
// text a step sees, so "quote" and its "unquote" must fall in the same one.
func (p Pipeline) Apply(said string) string {
	text := said
	for _, s := range textSteps {
		if text != "" && s.on(p) {
			text = s.apply(text)
		}
	}
	return text
}
