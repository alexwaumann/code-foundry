package cleanup

import (
	"slices"
	"strings"

	unicodenorm "golang.org/x/text/unicode/norm"
)

// Terms are words that are never taken for a filler, a slip or a number, and are written as they
// were heard: names and vocabulary. Only a correction that puts another such word in its place, or
// a repeat, removes one. The zero value protects nothing.
type Terms struct {
	words set
	// doubled are those that a term says twice itself ("Duran Duran"): said twice is no repeat.
	doubled set
	// several are the terms of several words, each word bare.
	several [][]string
}

// NewTerms protects terms as the person writes them. A term of several words protects each
// of them; a single letter protects nothing.
func NewTerms(terms []string) Terms {
	t := Terms{words: set{}, doubled: set{}}
	for _, term := range terms {
		before := ""
		fields := strings.Fields(term)
		if len(fields) > 1 {
			several := make([]string, len(fields))
			for i, w := range fields {
				several[i] = bare(w)
			}
			t.several = append(t.several, several)
		}
		for _, w := range fields {
			b := bare(w)
			if len([]rune(b)) >= 2 {
				t.words[b] = struct{}{}
				if b == before {
					t.doubled[b] = struct{}{}
				}
			}
			before = b
		}
	}
	return t
}

func (t Terms) has(word string) bool { return len(t.words) > 0 && t.words.has(bare(word)) }

// leading is the longest term of several words that words start with, as it stands there, and how
// many words it has.
func (t Terms) leading(words []gapped) (text string, n int) {
	for _, term := range t.several {
		if len(term) <= n || len(term) > len(words) {
			continue
		}
		var b strings.Builder
		for i, w := range term {
			if bare(words[i].word) != w {
				break
			}
			if i > 0 {
				b.WriteString(words[i].gap)
			}
			b.WriteString(words[i].word)
			if i == len(term)-1 {
				text, n = b.String(), len(term)
			}
		}
	}
	return text, n
}

func (t Terms) hasAny(words []string) bool { return slices.ContainsFunc(words, t.has) }

// bare is a word as terms are compared: composed and in lower case, without punctuation
// before it (but "$" and "#") or after it (but "%").
func bare(word string) string {
	mark := func(also string) func(rune) bool {
		return func(r rune) bool { return !isAlnum(r) && r != '_' && !strings.ContainsRune(also, r) }
	}
	word = unicodenorm.NFC.String(strings.ToLower(word))
	return strings.TrimRightFunc(strings.TrimLeftFunc(word, mark("$#")), mark("%"))
}

// surfaceLocked reports a word whose marks are part of it: code, links, versions, amounts,
// CJK. Its punctuation is never edited. A plain whole number may still get another mark.
func surfaceLocked(word string) bool {
	if hasCJK(word) || strings.ContainsAny(word, "@/\\_`-") || hasInnerUpper(word) {
		return true
	}
	if hasNumber(word) && !all(norm(word), isDigit) {
		return true
	}
	parts := 0
	for part := range strings.SplitSeq(word, ".") {
		if strings.IndexFunc(part, isAlnum) >= 0 {
			parts++
		}
	}
	return parts > 1
}

func caseLocked(word string) bool { return surfaceLocked(word) || hasNumber(word) }

var (
	negations    = setOf("no not never none nothing nobody cannot neither nor without")
	backchannels = setOf("uh-huh mm-hmm mm-hm uh-uh")
)

func isNegation(norm string) bool { return negations.has(norm) || strings.HasSuffix(norm, "n't") }

func guarded(word string, terms Terms) bool {
	n := normStraight(word)
	if backchannels.has(n) {
		return terms.has(word)
	}
	return terms.has(word) || caseLocked(word) || isNegation(n)
}

func endsSentence(word string) bool {
	return endsWithAny(strings.TrimRight(word, closers+"\u00bb"), ".?!。？！")
}

// action is what happens to an atom.
type action int

const (
	keep action = iota
	deleteFiller
	deleteOpener
	deleteRestart
	deleteCorrection
)

func actionOf(state int) action {
	switch {
	case state == stateKeep:
		return keep
	case state <= stateOpenerI:
		return deleteOpener
	case state <= stateFillerE:
		return deleteFiller
	case state <= stateRestartE:
		return deleteRestart
	}
	return deleteCorrection
}

var (
	quotingVerbs   = setOf("am is are was were be been i'm he's she's it's we're they're you're say says said go goes went")
	quotedOpenings = setOf("i we you he she they it let's wait stop hey wow oh what why how")
)

// quotative reports the "like" that quotes: "she was like we should wait", never the filler
// of "it was like super flaky".
func quotative(words []string, i int) bool {
	if i == 0 || i+1 >= len(words) || norm(words[i]) != "like" {
		return false
	}
	return quotingVerbs.has(normStraight(words[i-1])) &&
		(startsWithAny(words[i+1], `"“‘`) || quotedOpenings.has(normStraight(words[i+1])))
}

var iMeanAfter = setOf("when whenever what whatever if")

// subordinateIMean reports the start of an "I mean" that is its clause's own ("what I mean
// is"), though tagged a filler. After a comma it is one.
func subordinateIMean(words []string, actions []action, i int) bool {
	return i > 0 && i+1 < len(words) &&
		actions[i] == deleteFiller && actions[i+1] == deleteFiller &&
		norm(words[i]) == "i" && norm(words[i+1]) == "mean" &&
		endsInWord(words[i-1], "") && iMeanAfter.has(norm(words[i-1]))
}

var (
	likedThings = setOf("the this that these those it them him her us me you my our your his its their")
	notGerunds  = setOf("anything everything nothing something")
	beforeDo    = setOf("to let's lets can could will would shall should may might must")
	likers      = setOf("i you we they who")
)

// verbLike reports the "like" that is a verb: "I do like the layout", "you actually like it".
func verbLike(words []string, i int) bool {
	if i == 0 || i+1 >= len(words) || norm(words[i]) != "like" || !endsInWord(words[i-1], "'’") {
		return false
	}
	right := normStraight(words[i+1])
	thing := likedThings.has(right) || len(right) >= 5 && strings.HasSuffix(right, "ing") && !notGerunds.has(right)
	anyThing := thing || right == "a" || right == "an"
	before := ""
	if i >= 2 && endsInWord(words[i-2], "'’") {
		before = normStraight(words[i-2])
	}
	switch normStraight(words[i-1]) {
	case "don't", "doesn't", "didn't":
		return anyThing
	case "do", "does", "did":
		return thing && before != "" && !beforeDo.has(before)
	case "actually", "really":
		return anyThing && likers.has(before)
	}
	return false
}

// laLa reports a part of "la la", which is no stutter.
func laLa(words []string, i int) bool {
	return norm(words[i]) == "la" && (norm(wordAt(words, i+1)) == "la" || norm(wordAt(words, i-1)) == "la")
}

// uhOh reports the first half of "uh oh" and "uh huh", which are words in two parts. Hex has
// no such guard.
func uhOh(words []string, i int) bool {
	next := norm(wordAt(words, i+1))
	return norm(words[i]) == "uh" && endsInWord(words[i], "") && (next == "oh" || next == "huh")
}

var (
	noObjectAfter = setOf("and but or nor so yet if when whenever while because since although though unless until " +
		"whereas whether where i you he she we they who the a an am is are was were")
	leadingPrepositions = setOf("at by for from in of on to with")
	stutterFollowers    = setOf("i you he she we they the a an my our your his her their")
)

// clauseBoundary reports a pronoun that ends one clause before the same one starts the next:
// "drop it, it works".
func clauseBoundary(words []string, start, end int) bool {
	if end-start != 1 || start == 0 || end+1 >= len(words) || !strings.HasSuffix(words[start], ",") {
		return false
	}
	n := norm(words[start])
	if n != "it" && n != "that" && n != "this" || norm(words[end]) != n || !endsInWord(words[start-1], "") {
		return false
	}
	before := norm(words[start-1])
	if noObjectAfter.has(before) || start == 1 && leadingPrepositions.has(before) {
		return false
	}
	return !stutterFollowers.has(normStraight(words[end+1]))
}

// finalActually reports a "correction" that ends its clause in "actually": nothing follows
// that would correct it.
func finalActually(words []string, actions []action, start, end int) bool {
	last := words[end-1]
	return end-start >= 2 && slices.Contains(actions[start:end], deleteCorrection) && norm(last) == "actually" &&
		(end == len(words) || endsSentence(last) || endsWithAny(strings.TrimRight(last, closers), ";:"))
}

var (
	questionWords = setOf("what why how where who when")
	repairCues    = setOf("wait sorry mean meant instead rather")
)

// replaces reports whether the word after a correction (words[end]) may stand for the
// guarded word i it removes: a number for a number, code for code, a name for a name.
func replaces(words []string, start, end, i int, terms Terms) bool {
	if end >= len(words) {
		return false
	}
	word, right := words[i], words[end]
	if n := normStraight(word); isNegation(n) {
		cue := false
		if n == "no" && !questionWords.has(normStraight(right)) {
			for _, w := range words[start:end] {
				cue = cue || repairCues.has(norm(w))
			}
		}
		if !cue && !isNegation(normStraight(right)) {
			return false
		}
	}
	if hasNumber(word) && !hasNumber(right) {
		if _, ok := writeNumber([]string{right}, "", ""); !ok {
			return false
		}
	}
	if hasCJK(word) && !hasCJK(right) {
		return false
	}
	names := startsUpper(word) && startsUpper(right)
	if surfaceLocked(word) && !surfaceLocked(right) && !names {
		return false
	}
	return !terms.has(word) || terms.has(right) || surfaceLocked(right) || names
}

func sameWords(a, b []string) bool {
	for i := range a {
		if n := norm(a[i]); n == "" || n != norm(b[i]) {
			return false
		}
	}
	return true
}

func allKept(actions []action) bool {
	for _, a := range actions {
		if a != keep {
			return false
		}
	}
	return true
}

func isBareNo(word string) bool {
	n := norm(word)
	return n == "no" || n == "not" || n == "never"
}

// repeats marks the words of start..end that are said again right after end, as one repeat
// or several stacked ones with fillers between: "can't we, uh, can't we", "I, I don't, I
// don't".
func repeats(words []string, actions []action, start, end int) []bool {
	n := end - start
	type step struct {
		to     int
		repeat bool
	}
	ok := make([]bool, n+1) // everything from here on to end is repeats and fillers
	steps := make([]step, n)
	ok[n] = true
	for off := n - 1; off >= 0; off-- {
		at := start + off
		if actions[at] == deleteFiller && ok[off+1] {
			ok[off], steps[off] = true, step{off + 1, false}
			continue
		}
		for next := n; next > off; next-- {
			size := next - off
			if ok[next] && end+size <= len(words) && allKept(actions[end:end+size]) &&
				sameWords(words[at:start+next], words[end:end+size]) && (size != 1 || !isBareNo(words[at])) {
				ok[off], steps[off] = true, step{next, true}
				break
			}
		}
	}
	mask := make([]bool, n)
	first := 0
	for !ok[first] {
		first++
	}
	for off := first; off < n; off = steps[off].to {
		for i := off; i < steps[off].to; i++ {
			mask[i] = steps[off].repeat
		}
	}
	return mask
}

// enforce takes back the deletions that would lose something: a whole run is kept when any
// guarded word in it would go, and a word is kept where the words around it show that it is
// the sentence's own. paired marks the atoms of a slip with its correction's cue, the one
// deletion that may remove a guarded word. It returns how many words were kept.
func enforce(words []string, actions []action, paired []bool, terms Terms) int {
	kept := 0
	keepAll := func(from, to int) {
		clear(actions[from:to])
		kept += to - from
	}
	for start := 0; start < len(actions); {
		if actions[start] == keep {
			start++
			continue
		}
		// Fillers and openers at the front are judged on their own, so that a guarded word in
		// what follows does not keep them, or the other way round.
		end := start + 1
		if first := actions[start]; first == deleteFiller || first == deleteOpener {
			for end < len(actions) && actions[end] == first {
				end++
			}
		} else {
			for end < len(actions) && actions[end] != keep {
				end++
			}
		}
		if from, ok := acrossSentence(words, actions, start, end); ok {
			keepAll(start, from)
			start = from
			continue
		}
		wholeSlip := start == 0 || !paired[start-1] || actions[start-1] != keep
		repeated := repeats(words, actions, start, end)
		veto := finalActually(words, actions, start, end) || clauseBoundary(words, start, end)
		for i := start; i < end && !veto; i++ {
			veto = quotative(words, i) || verbLike(words, i) || laLa(words, i) || uhOh(words, i) ||
				(!repeated[i-start] || len(terms.doubled) > 0 && terms.doubled.has(bare(words[i]))) && guarded(words[i], terms) &&
					(!wholeSlip || !paired[i] || !replaces(words, start, end, i, terms))
		}
		if veto {
			keepAll(start, end)
		} else {
			for i := start; i < end; i++ {
				if subordinateIMean(words, actions, i) {
					keepAll(i, i+2)
				}
			}
		}
		start = end
	}
	if !slices.Contains(actions, keep) {
		keepAll(0, len(actions))
	}
	return kept
}

// acrossSentence finds a run that would remove the end of the sentence before it. Unless it
// is only fillers or said again in full, the words up to that end stay: from is after them.
func acrossSentence(words []string, actions []action, start, end int) (from int, ok bool) {
	before := start - 1
	for before >= 0 && actions[before] != keep {
		before--
	}
	if before < 0 || endsSentence(words[before]) {
		return 0, false
	}
	last := start
	for last < end && !endsSentence(words[last]) {
		last++
	}
	if last == end {
		return 0, false
	}
	fillers := true
	for _, a := range actions[start : last+1] {
		fillers = fillers && a == deleteFiller
	}
	n := last + 1 - start
	again := end+n <= len(words) && allKept(actions[end:end+n]) && sameWords(words[start:last+1], words[end:end+n]) &&
		(n != 1 || !isBareNo(words[start]) && endsSentence(words[end]))
	return last + 1, !fillers && !again
}
