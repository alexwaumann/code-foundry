package dictate

import (
	"slices"
	"strings"
	"unicode"
)

// What a correction teaches (docs/notes/dictation-corrections.md): the user fixed a word that
// dictation got wrong, and the word they typed is how it is spelled. Most edits of a dictated text
// are something else, a better word, another day, a plural, and one learned by mistake changes
// everything dictated later, so all that is in doubt teaches nothing.
//
// Reading the replacements off a word diff, what makes a word look like a name and how much change
// is a rewrite start from Hex's correction_terms.rs and correction_pairs.rs (MIT, see
// gui/frontend/public/HEX-LICENSE.md). Hex learns a term from any name-like word; here it must also
// sound like what it replaced.

const (
	// maxEditWords bounds the texts that are compared.
	maxEditWords = 400
	// maxLearned is how many terms one edited text teaches.
	maxLearned = 3
	// maxHeardWords is how many words may stand where a term belongs, and maxTermWords how many
	// the term has.
	maxHeardWords = 4
	maxTermWords  = 3
	// minTermLetters keeps abbreviations out: two letters sound like anything.
	minTermLetters = 3
	// Up to minRewrite words may change in a text of any length.
	minRewrite = 3
)

// How far a term may sound from what it replaced (soundDistance), by what is known of the two.
const (
	// sameSound is for two real words or names: "Dan" is not a misheard "Don".
	sameSound = 0.08
	// nameSound is for a name that nobody knows: it may be somebody's all the same.
	nameSound = 0.15
	// likeSound is for a real word in the place of a name.
	likeSound = 0.25
	// looseSound is for what was no word to begin with.
	looseSound = 0.34
)

// Correction is a term the user taught, and what they put it in the place of. Heard is a misheard form
// of the term only when it can always be replaced.
type Correction struct {
	Term
	Heard string
}

// Corrections is what the user taught by making edited out of written, a text as dictation wrote it.
// Each term is Learned, and has the misheard form only where nobody would say it and mean it. Without
// the Mac's list of English words it is none: everything would look like a name.
func Corrections(written, edited string) []Correction {
	if written == edited {
		return nil
	}
	return corrections(written, edited, readWordList(wordListFile))
}

func corrections(written, edited string, english wordList) []Correction {
	if len(english) == 0 {
		return nil
	}
	was, is := editWords(written), editWords(edited)
	if len(was) == 0 || len(is) == 0 || len(was) > maxEditWords || len(is) > maxEditWords {
		return nil
	}
	same, hunks := diffWords(was, is)
	changed := 0
	for _, h := range hunks {
		changed += h.was[1] - h.was[0]
	}
	if changed > minRewrite && changed*2 > len(was) {
		return nil
	}
	j := judge{english: english}
	var out []Correction
	take := func(c Correction, ok bool) {
		if ok && len(out) < maxLearned && !slices.ContainsFunc(out, func(o Correction) bool { return TermKey(o.Spell) == TermKey(c.Spell) }) {
			out = append(out, c)
		}
	}
	for _, m := range same {
		take(j.recased(was[m[0]], is[m[1]]))
	}
	for _, h := range hunks {
		heard, typed := was[h.was[0]:h.was[1]], is[h.is[0]:h.is[1]]
		if len(heard) == 0 || len(typed) == 0 {
			continue
		}
		var before *editWord
		if h.is[0] > 0 {
			before = &is[h.is[0]-1]
		}
		if len(heard) == len(typed) {
			// Words fixed next to each other are each their own: "cloud code" to "Claude Code" is
			// about one of them.
			for i := range heard {
				take(j.learned(heard[i:i+1], typed[i:i+1], before))
				before = &typed[i]
			}
			continue
		}
		// What was typed on after the dictated text, or before it, stands with a last or first word
		// that was corrected: the part that sounds most like it is the correction.
		if h.was[1] == len(was) && len(typed) > 1 {
			typed = bestPart(heard, typed, func(n int) []editWord { return typed[:n] })
		} else if h.was[0] == 0 && len(typed) > 1 {
			all := typed
			typed = bestPart(heard, typed, func(n int) []editWord { return all[len(all)-n:] })
			if n := len(all) - len(typed); n > 0 {
				before = &all[n-1]
			}
		}
		take(j.learned(heard, typed, before))
	}
	return out
}

func bestPart(heard, typed []editWord, part func(n int) []editWord) []editWord {
	best, distance := typed, 2.0
	want := joinWords(heard, "")
	for n := 1; n <= min(len(typed), maxTermWords); n++ {
		if d, _ := soundsAlike(want, joinWords(part(n), "")); d < distance {
			best, distance = part(n), d
		}
	}
	return best
}

// editWord is a word as the two texts are compared: without the marks around it and a possessive.
type editWord struct {
	text, key string
	// starts: it opens a sentence or a line, where a capital says nothing.
	starts bool
	// plain: it has only letters, hyphens and apostrophes, and nothing around it makes it code.
	plain bool
}

func editWords(text string) []editWord {
	var out []editWord
	starts := true
	for line := range strings.Lines(text) {
		starts = true
		for token := range strings.FieldsSeq(line) {
			from := strings.IndexFunc(token, isWordRune)
			if from < 0 {
				starts = starts || endsSentence(token)
				continue
			}
			to := strings.LastIndexFunc(token, func(r rune) bool { return isWordRune(r) || unicode.IsMark(r) })
			for to++; to < len(token) && token[to]&0xC0 == 0x80; to++ {
			}
			w := editWord{text: token[from:to], starts: starts}
			if suffix, bare, ok := cutSuffix(w.text); ok && len(suffix) > 1 {
				w.text = bare
			}
			w.plain = strings.Trim(token[:from], "(\"'“‘«[*`") == "" && strings.Trim(token[to:], ".,;:!?…)\"'”’»]*`") == "" &&
				!strings.ContainsFunc(w.text, func(r rune) bool {
					return !unicode.IsLetter(r) && !unicode.IsMark(r) && !isApostrophe(r) && r != '-'
				})
			w.key = wordKey(w.text)
			out = append(out, w)
			starts = endsSentence(token)
		}
	}
	return out
}

func endsSentence(token string) bool {
	switch strings.ToLower(token) {
	case "mr.", "mrs.", "ms.", "dr.", "prof.", "st.", "vs.", "e.g.", "i.e.":
		return false
	}
	return endsWithAny(strings.TrimRight(token, "\"'”’)]»"), ".!?:…")
}

func joinWords(words []editWord, with string) string {
	texts := make([]string, len(words))
	for i, w := range words {
		texts[i] = w.text
	}
	return strings.Join(texts, with)
}

// hunk is the words of both texts between two that stayed, as ranges.
type hunk struct{ was, is [2]int }

// diffWords pairs the words that stayed, in any case, and returns what stands between them.
func diffWords(was, is []editWord) (same [][2]int, hunks []hunk) {
	longest := make([][]int, len(was)+1)
	for i := range longest {
		longest[i] = make([]int, len(is)+1)
	}
	for i := len(was) - 1; i >= 0; i-- {
		for j := len(is) - 1; j >= 0; j-- {
			if was[i].key == is[j].key {
				longest[i][j] = longest[i+1][j+1] + 1
			} else {
				longest[i][j] = max(longest[i+1][j], longest[i][j+1])
			}
		}
	}
	i, j := 0, 0
	from := [2]int{}
	between := func() {
		if from[0] < i || from[1] < j {
			hunks = append(hunks, hunk{was: [2]int{from[0], i}, is: [2]int{from[1], j}})
		}
	}
	for i < len(was) && j < len(is) {
		switch {
		case was[i].key == is[j].key:
			between()
			same = append(same, [2]int{i, j})
			i, j = i+1, j+1
			from = [2]int{i, j}
		case longest[i+1][j] >= longest[i][j+1]:
			i++
		default:
			j++
		}
	}
	i, j = len(was), len(is)
	between()
	return same, hunks
}

// judge decides about one replacement.
type judge struct{ english wordList }

// ordinary reports a word of the language, also as a plural, a past and so on, and as the British
// spell it.
func (j judge) ordinary(w string) bool {
	known := func(w string) bool {
		if closedWords[w] || commonWords[w] || calendarWords[w] || newWords[w] || jargon[w] {
			return true
		}
		common, _ := j.english.spelled(w)
		return common
	}
	if inflected(w, known) {
		return true
	}
	for _, e := range []struct{ end, base string }{{"est", ""}, {"est", "e"}, {"iest", "y"}, {"ier", "y"}, {"ily", "y"}} {
		stem, ok := strings.CutSuffix(w, e.end)
		if n := len(stem); ok && n >= 3 && (known(stem+e.base) || e.base == "" && stem[n-1] == stem[n-2] && known(stem[:n-1])) {
			return true
		}
	}
	us := american(w)
	return us != w && inflected(us, known)
}

func american(w string) string { return strings.TrimSpace(britishSpelling.Replace(w + " ")) }

var britishSpelling = strings.NewReplacer("our", "or", "isation", "ization", "ise", "ize", "ising", "izing", "yse", "yze", "ysing", "yzing",
	"tre ", "ter ", "tres ", "ters ", "tred ", "tered ", "bre ", "ber ", "ence ", "ense ", "ogue", "og", "lling", "ling", "lled", "led", "ller", "ler")

// name reports a name that people know (Austin, Claude, Hassan), or a day or month.
func (j judge) name(w string) bool {
	_, proper := j.english.spelled(w)
	return proper || calendarWords[w] || peopleNames[w]
}

// recased is for a word whose capitals alone changed. Only capitals inside it say how a name is
// written; the others are a sentence's, a heading's, or SHOUTED.
func (j judge) recased(heard, typed editWord) (Correction, bool) {
	if heard.text == typed.text || !typed.plain || len([]rune(typed.key)) < minTermLetters || !hasInnerCapital(typed.text) || j.codeName(typed.text) {
		return Correction{}, false
	}
	return Correction{Term: Term{Spell: typed.text, Learned: true}, Heard: heard.text}, true
}

// codeName reports a name in code, "getUser" or "ComposerDictation": told to Whisper, it writes
// people's ordinary words together.
func (j judge) codeName(word string) bool {
	if !hasInnerCapital(word) || productNames[strings.ToLower(word)] {
		return false
	}
	if first := []rune(word)[0]; unicode.IsLower(first) {
		return true
	}
	return slices.ContainsFunc(capitalParts(word), func(p string) bool {
		return spokenParts[p] || len(p) >= 3 && j.ordinary(p)
	})
}

// capitalParts cuts a word before each capital that follows a small letter, in lower case.
func capitalParts(word string) []string {
	var out []string
	runes := []rune(word)
	start := 0
	for i := 1; i <= len(runes); i++ {
		if i == len(runes) || !unicode.IsLetter(runes[i]) || unicode.IsUpper(runes[i]) && unicode.IsLower(runes[i-1]) {
			if p := strings.TrimFunc(string(runes[start:i]), func(r rune) bool { return !unicode.IsLetter(r) }); p != "" {
				out = append(out, strings.ToLower(p))
			}
			start = i
		}
	}
	return out
}

// learned is the term that typed teaches in the place of heard, after the word before.
func (j judge) learned(heard, typed []editWord, before *editWord) (Correction, bool) {
	var none Correction
	if len(heard) > maxHeardWords || len(typed) > maxTermWords {
		return none, false
	}
	for _, w := range typed {
		if !w.plain || closedWords[w.key] || calendarWords[w.key] {
			return none, false
		}
	}
	allCommon := true
	for _, w := range heard {
		if !w.plain || calendarWords[w.key] || closedWords[w.key] && len(heard) == 1 {
			return none, false
		}
		allCommon = allCommon && commonWords[w.key]
	}
	spell, form := joinWords(typed, " "), joinWords(heard, " ")
	was, is := plainLetters(form), plainLetters(spell)
	if len([]rune(is)) < minTermLetters || len([]rune(was)) < minTermLetters {
		return none, false
	}
	product := productNames[is]
	switch {
	case was == is && !product && !j.respelled(heard, typed): // "set up" to "setup"
		return none, false
	case swapped(was, is): // "becuase"
		return none, false
	case was != is && (strings.HasPrefix(was, is) || strings.HasPrefix(is, was)): // "run" to "runs", "config" to "configuration"
		return none, false
	}
	// "Behaviour" for "behavior", and "Scrolled" for "scroll hide".
	if len(typed) == 1 && !product && j.ordinary(is) && (len(heard) > 1 || american(is) == american(was)) {
		return none, false
	}
	real := true // every word is one that people know
	for i, w := range typed {
		known, ok := j.nameLike(w, before)
		if !ok {
			return none, false
		}
		real = real && known
		before = &typed[i]
	}
	heardReal, heardName := true, true
	for _, w := range heard {
		product := productNames[w.key]
		heardName = heardName && (product || w.text != w.key && !w.starts)
		heardReal = heardReal && (product || j.ordinary(w.key) || j.name(w.key))
	}
	lower := spell == strings.ToLower(spell)
	if lower && !product {
		// In small letters it could be a slip of the fingers. It is not where nonsense stood before,
		// or several words that are not all everyday ones.
		if len(heard) == 1 && heardReal || allCommon || slices.ContainsFunc(heard, func(w editWord) bool { return closedWords[w.key] }) {
			return none, false
		}
	}
	distance, start := soundsAlike(was, is)
	limit := looseSound
	switch {
	case real && !product && (heardReal || j.ordinary(is)), heardName && heardReal && len(heard) == 1:
		limit = sameSound
	case heardName && !product: // nobody is called Supabase
		limit = nameSound
	case heardReal:
		limit = likeSound
	}
	if !start || distance > limit {
		return none, false
	}
	if len(heard) == 1 && heardReal && !product && !real && (distance > sameSound || letterLost(was, is)) && oneLetterApart(was, is) {
		return none, false // "Stepgen", "Barcelna"
	}
	c := Correction{Term: Term{Spell: spell, Learned: true}, Heard: form}
	if j.neverMeant(heard, was == is) {
		c.Misheard = []string{form}
	}
	return c, true
}

// nameLike reports whether a typed word can be a term, or part of one, and whether it is a word or
// name that people know. An ordinary word needs a capital that nothing else explains.
func (j judge) nameLike(w editWord, before *editWord) (known, ok bool) {
	if productNames[w.key] {
		return false, !w.starts || w.text == w.key || hasInnerCapital(w.text)
	}
	if j.codeName(w.text) {
		return false, false
	}
	capital := isTitled(w.text)
	if !j.ordinary(w.key) {
		known = j.name(w.key)
		return known, capital && !w.starts || !capital && !known
	}
	if !capital || w.starts || commonWords[w.key] || inflected(w.key, func(w string) bool { return commonWords[w] || newWords[w] }) {
		return true, false
	}
	// In a heading every word has one.
	return true, before != nil && (before.starts || before.text == before.key)
}

// respelled reports that the same letters became a name: a word that is none and its neighbour
// written together ("rip grep"), or two names ("Raghu Nathan"), or one that got its accents ("Muller").
func (j judge) respelled(heard, typed []editWord) bool {
	if len(heard) == 1 {
		return len(typed) == 1 && heard[0].key != typed[0].key && !strings.Contains(heard[0].text+typed[0].text, "-") && !j.ordinary(heard[0].key)
	}
	names := true
	for _, w := range heard {
		ordinary, name := j.ordinary(w.key), j.name(w.key)
		if !ordinary && !name {
			return true
		}
		names = names && !ordinary
	}
	return names
}

// neverMeant reports a form that nobody says and means as it is, so that it can always be replaced:
// one with a word that is none, or several words, one of them uncommon and none of them small.
// "Kovalchik" and "cube cuttle", but not "whales" and "for sale". The term's own letters in several
// words (joined) are more often meant: "a big query". What was written as a name is somebody's, known
// here or not: a colleague Shemansky is not to become Szymanski.
func (j judge) neverMeant(heard []editWord, joined bool) bool {
	nonsense, rare := false, false
	if !slices.ContainsFunc(heard, func(w editWord) bool { return !isTitled(w.text) || hasInnerCapital(w.text) }) {
		return false
	}
	for _, w := range heard {
		if closedWords[w.key] {
			return false
		}
		rare = rare || !commonWords[w.key] && !j.name(w.key)
		nonsense = nonsense || !j.ordinary(w.key) && !j.name(w.key) && !productNames[w.key]
	}
	return nonsense || rare && len(heard) > 1 && !joined
}
