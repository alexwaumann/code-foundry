package cleanup

import (
	"errors"
	"math"
	"strings"
	"unicode"
	"unicode/utf8"
)

// logits are what the model said of one atom.
type logits struct {
	action, left, right, casing, span []float32
}

// readLogits cuts the heads of a run of n tokens into one logits per token.
func readLogits(heads [5][]float32, n int) ([]logits, error) {
	for i, h := range heads {
		if len(h) != n*HeadWidths[i] {
			return nil, errors.New("the clean-up model's output has the wrong size")
		}
		for _, v := range h {
			if v64 := float64(v); math.IsNaN(v64) || math.IsInf(v64, 0) {
				return nil, errors.New("the clean-up model's output is not finite")
			}
		}
	}
	row := func(head, i int) []float32 { return heads[head][i*HeadWidths[head] : (i+1)*HeadWidths[head]] }
	out := make([]logits, n)
	for i := range out {
		out[i] = logits{action: row(0, i), left: row(1, i), right: row(2, i), casing: row(3, i), span: row(4, i)}
	}
	return out, nil
}

// Removed is how many words one clean-up took out, by what they were, and how many of those
// the model named the guard kept.
type Removed struct {
	Fillers, Openers, Restarts, Corrections int
	Kept                                    int
}

func (r *Removed) add(o Removed) {
	r.Fillers += o.Fillers
	r.Openers += o.Openers
	r.Restarts += o.Restarts
	r.Corrections += o.Corrections
	r.Kept += o.Kept
}

// decodeLine is a line written as the model's scores of its atoms say, within what the guard
// and the closed grammars allow.
func decodeLine(line atoms, scores []logits, c *config, from Recognizer, terms Terms) (string, Removed, error) {
	if len(line.items) != len(scores) {
		return "", Removed{}, errors.New("the clean-up model answered for another number of words")
	}
	d := c.DecodeByRecognizer[from]
	emissions, spanEmissions := make([][]float32, len(scores)), make([][]float32, len(scores))
	for i, s := range scores {
		emissions[i], spanEmissions[i] = s.action, s.span
		if !d.DeleteOpeners {
			row := append([]float32(nil), s.action...)
			row[stateOpenerB], row[stateOpenerI] = float32(never), float32(never)
			emissions[i] = row
		}
	}
	states := actionCRF(c.ActionCRF, d.KeepBias).gated(emissions, d.MinSpanProb)
	actions, paired := make([]action, len(states)), make([]bool, len(states))
	for i, s := range states {
		actions[i], paired[i] = actionOf(s), s >= stateReparandumB
	}
	removed := Removed{Kept: enforce(line.cores(), actions, paired, terms)}
	for _, a := range actions {
		switch a {
		case deleteFiller:
			removed.Fillers++
		case deleteOpener:
			removed.Openers++
		case deleteRestart:
			removed.Restarts++
		case deleteCorrection:
			removed.Corrections++
		}
	}
	r := renderer{
		line: line, scores: scores, actions: actions, config: c, decoding: d, from: from, terms: terms,
		spans: spanCRF().gatedSpans(spanEmissions, d.MinSpanProb),
	}
	return r.render(), removed, nil
}

// winner is the likeliest edit, or 0 (none) when it is less likely than floor.
func winner(scores []float32, floor float64) int {
	best := 0
	for i, v := range scores {
		if v > scores[best] {
			best = i
		}
	}
	total := 0.0
	for _, v := range scores {
		total += math.Exp(float64(v - scores[best]))
	}
	if 1/total >= floor {
		return best
	}
	return 0
}

// recase edits a word's case. Only a word that starts with a letter gets another first one.
func recase(word string, edit int) string {
	r, n := utf8.DecodeRuneInString(word)
	switch edit {
	case caseCapFirst:
		return string(unicode.ToUpper(r)) + word[n:]
	case caseLowerFirst:
		return string(unicode.ToLower(r)) + word[n:]
	case caseAllCaps:
		return strings.ToUpper(word)
	}
	return word
}

var punctMarks = [...]string{punctComma: ",", punctPeriod: ".", punctQuestion: "?", punctExclamation: "!", punctColon: ":", punctBullet: ""}

// repunctuate edits the mark after a word and the gap to the next one (last: there is none).
func repunctuate(word, gap string, edit int, next string, last bool) (string, string) {
	if edit == punctKeep || last && (edit == punctNewline || edit == punctBullet) {
		return word, gap
	}
	end := len(strings.TrimRight(word, closers))
	stem := strings.TrimRight(word[:end], ",.?!;:—–")
	out := stem + punctMarks[edit] + word[end:]
	switch edit {
	case punctNewline:
		return out, "\n"
	case punctBullet:
		return out, "\n- "
	}
	left := strings.Map(func(r rune) rune {
		if isDash(r) || r == '-' {
			return -1
		}
		return r
	}, gap)
	if left == "" && gap != "" && !last {
		// The dash was all that kept the words apart.
		first, _ := firstRune(next)
		before, _ := lastRune(stem)
		if !cjk(first) && !cjk(before) {
			left = " "
		}
	}
	return out, left
}

var (
	prepositions = setOf("about against among at between by despite during for from in into of on onto through to " +
		"toward towards under upon via with within without")
	auxiliaries = setOf("am is are was were be isn't aren't wasn't weren't do does did don't doesn't didn't have has " +
		"had haven't hasn't hadn't can can't cannot could couldn't should shouldn't would wouldn't will won't shall " +
		"may might must")
	relatives = setOf("what which who whom where whatever whichever")
)

// dangles reports a word that no sentence ends with, going by the next one: an article, or a
// preposition before an auxiliary outside a clause that asks ("what is this used for").
func dangles(word string, starts bool, next string, asks bool) bool {
	n := norm(word)
	if n == "the" || n == "an" || word == "a" || starts && word == "A" {
		return true
	}
	return !asks && prepositions.has(n) && auxiliaries.has(normStraight(next))
}

// renderer writes a line once it is settled which atoms stay. It makes edits only: an atom
// nothing is said of is written as it was heard, with its gap.
type renderer struct {
	line     atoms
	scores   []logits
	actions  []action
	spans    []int
	config   *config
	decoding decoding
	from     Recognizer
	terms    Terms
}

func (r renderer) render() string {
	items := r.line.items
	var kept []int
	for i, a := range r.actions {
		if a == keep {
			kept = append(kept, i)
		}
	}
	var out strings.Builder
	out.WriteString(r.line.lead)
	afterMark := true     // a sentence starts here, or something after a colon
	afterSentence := true // a sentence starts here
	asks := false         // the clause has a "what", a "who"
	previous := -1        // the last atom written
	for m := 0; m < len(kept); {
		start := kept[m]
		text, consumed := r.written(kept, m, previous)
		i := start + consumed - 1
		m += consumed
		it := items[i]
		next, last, nextWord := len(items), true, ""
		if m < len(kept) {
			next, last, nextWord = kept[m], false, items[kept[m]].core
		}
		seam := next > i+1 // words were removed after this one
		surface, cased := surfaceLocked(text), caseLocked(text)
		for _, a := range items[start : i+1] {
			asks = asks || relatives.has(norm(a.core))
			surface = surface || surfaceLocked(a.core)
			cased = cased || caseLocked(a.core) || r.terms.has(a.core)
		}
		punct := punctKeep
		if !surface {
			punct = r.punct(i, next, seam, last)
		}
		marked := hasMark(it)
		if !seam && !marked && !last && (punct == punctPeriod || punct == punctQuestion) &&
			dangles(it.core, afterMark, nextWord, asks) {
			punct = punctKeep
		}
		if !cased {
			text = recase(text, r.casing(text, nextWord, start, previous, afterMark, afterSentence))
		}
		gap := it.gap
		if last && seam {
			gap = items[len(items)-1].gap
		}
		text, gap = repunctuate(text, gap, punct, nextWord, last)
		out.WriteString(text)
		out.WriteString(gap)

		stem := strings.TrimRight(text, closers+"\u00bb")
		afterSentence = strings.Contains(gap, "\n") || endsWithAny(stem, ".?!。？！")
		afterMark = afterSentence || endsWithAny(stem, ":：")
		asks = asks && !afterMark
		previous = i
	}
	if r.decoding.WriteNumbersAndCodes {
		return writeClocks(out.String())
	}
	return out.String()
}

// written is the word kept[m], or, where the model tagged a whole run of kept atoms as a
// number, an address, a link, code or a measure and its grammar reads them, what they are
// written as; consumed is how many atoms that is.
func (r renderer) written(kept []int, m, previous int) (text string, consumed int) {
	start := kept[m]
	text = r.line.items[start].core
	if !r.decoding.WriteNumbersAndCodes || r.spans[start]%2 == 0 {
		return text, 1
	}
	end := start + 1
	for end < len(r.spans) && r.spans[end] == r.spans[start]+1 {
		end++
	}
	if !allKept(r.actions[start:end]) || r.terms.hasAny(r.line.cores()[start:end]) {
		return text, 1
	}
	before, after := "", ""
	if previous >= 0 {
		before = r.line.items[previous].core
	}
	if m+end-start < len(kept) {
		after = r.line.items[kept[m+end-start]].core
	}
	if formatted, ok := writeSpan(spanKind(r.spans[start]), r.line.cores()[start:end], before, after); ok {
		return formatted, end - start
	}
	return text, 1
}

// hasMark reports whether the recogniser wrote a mark or a dash after the word.
func hasMark(it atom) bool {
	return endsWithAny(strings.TrimRight(it.core, closers), ",.?!;:") || hasDash(it.gap)
}

func hasDash(gap string) bool {
	return strings.ContainsAny(gap, "—–") || strings.Contains(gap, "--")
}

// punct is the edit of the mark between atom i and the next kept one.
func (r renderer) punct(i, next int, seam, last bool) int {
	items := r.line.items
	var x [punctFeatures]float32
	copy(x[:widthPunct], r.scores[i].left)
	if !last {
		copy(x[widthPunct:2*widthPunct], r.scores[next].right)
	}
	flag := func(at int, on bool) {
		if on {
			x[2*widthPunct+at] = 1
		}
	}
	flag(0, seam)
	flag(1, strings.HasSuffix(items[i].core, ",") || hasDash(items[i].gap))
	for _, it := range items[i+1 : next] {
		if endsWithAny(strings.TrimRight(it.core, closers), ".?!") {
			flag(2, true)
		}
	}
	scores := make([]float32, len(punctNames))
	marked := hasMark(items[i])
	for edit := range scores {
		if edit != punctKeep && !r.mayPunctuate(edit, seam, marked, last) {
			scores[edit] = float32(never)
			continue
		}
		sum := float32(0)
		for k, w := range r.config.PunctPair.Weight[edit] {
			sum += float32(w * x[k])
		}
		scores[edit] = r.config.PunctPair.Bias[edit] + sum
	}
	floor := r.decoding.MinPunctEdit
	if r.from.punctuates() && !seam {
		floor = r.decoding.MinNonseamPunctEdit
	}
	return winner(scores, floor)
}

func (r renderer) mayPunctuate(edit int, seam, marked, last bool) bool {
	if last && (edit == punctNewline || edit == punctBullet) {
		return false
	}
	if r.from.punctuates() {
		return (seam || marked) && edit <= punctQuestion
	}
	return seam || !marked && edit >= punctComma && edit <= punctQuestion
}

// casing is the edit of the case of the word written for atom start.
func (r renderer) casing(text, next string, start, previous int, afterMark, afterSentence bool) int {
	edit := winner(r.scores[start].casing, r.decoding.MinCaseEdit)
	lower := staysLower(text, next)
	if edit == caseCapFirst && (!afterMark || lower) {
		edit = caseKeep
	}
	if !afterSentence || edit == caseAllCaps || lower {
		return edit
	}
	// The sentence's first word was removed: the one that starts it now takes its capital.
	for _, it := range r.line.items[previous+1 : start] {
		if startsUpper(it.core) {
			return caseCapFirst
		}
	}
	return edit
}

var (
	commands    = setOf("bunx chmod chown journalctl kubectl mkdir npm npx pnpm podman pytest rustc rustup sudo systemctl")
	subcommands = setOf("branch build check checkout clippy clone commit diff fetch fmt install log merge nextest pull " +
		"push rebase run stash status test")
)

// staysLower reports a word that is small at a sentence's start, too: a command's name, "etc".
func staysLower(word, next string) bool {
	const closing = ",?!;:\"”)]"
	word = strings.TrimRight(strings.TrimLeft(word, openers), closing)
	if stem, ok := strings.CutSuffix(word, "."); ok && !strings.Contains(stem, ".") {
		word = stem
	}
	if word == "etc" || word == "vs" || commands.has(word) {
		return true
	}
	if word != "git" && word != "cargo" {
		return false
	}
	next = strings.TrimRight(strings.TrimRight(next, closing), ".")
	return strings.HasPrefix(next, "-") || subcommands.has(next)
}
