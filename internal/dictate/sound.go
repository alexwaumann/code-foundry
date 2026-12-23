package dictate

import (
	"strings"
	"unicode"

	"golang.org/x/text/unicode/norm"
)

// How alike two spellings sound, for corrections.go. soundsOf writes a spelling down as English
// would read it, roughly, and soundDistance compares two of those. It starts from Hex's
// phonetic_skeleton (short_terms.rs; MIT, see gui/frontend/public/HEX-LICENSE.md), which has only
// the consonants: "Dan" and "Don" are the same there, and here they are two people.

// The vowels: a, e, i, o and u are the short ones. The others are capitals.
const (
	soundAy  = 'A' // rain, whale
	soundEe  = 'E' // team, key
	soundEye = 'Y' // vite, my
	soundOh  = 'O' // code, goal
	soundOo  = 'U' // cube, view
	soundAw  = 'W' // Claude, law
	soundOw  = 'V' // cloud, now
)

const vowelSounds = "aeiouAEYOUWV"

func isVowelSound(r rune) bool { return strings.ContainsRune(vowelSounds, r) }

var foldedLetters = strings.NewReplacer("ł", "l", "ß", "ss", "ø", "o", "æ", "e", "œ", "e", "đ", "d", "ð", "d", "þ", "th", "ı", "i")

// plainLetters is text in lower case with only its letters and digits, without their accents.
func plainLetters(text string) string {
	var b strings.Builder
	for _, r := range foldedLetters.Replace(norm.NFD.String(strings.ToLower(text))) {
		if isWordRune(r) {
			b.WriteRune(r)
		}
	}
	return b.String()
}

// spelledSounds are the letters that are one consonant together, the longer ones first. "" is one
// that is not heard, and C, S, T and J are church, she, thin and judge.
var spelledSounds = []struct{ letters, sound string }{
	{"tsch", "C"}, {"tion", "Sn"}, {"sion", "Sn"},
	{"tch", "C"}, {"sch", "S"}, {"dge", "J"}, {"dgi", "J"},
	{"ck", "k"}, {"cz", "C"}, {"ch", "C"}, {"sh", "S"}, {"sz", "S"}, {"zh", "S"}, {"ph", "f"}, {"bh", "v"}, {"th", "T"},
	{"qu", "kw"}, {"ce", "se"}, {"ci", "si"}, {"cy", "si"},
}

// silentStarts are first letters that are not heard before the second and a vowel.
var silentStarts = []string{"kn", "gn", "pn", "ps", "wr", "pt"}

// irregularSounds are names that are said otherwise than they are spelled, some in two ways.
var irregularSounds = map[string]string{
	"aoife": "Efa", "dijkstra": "dYkstra", "jorge": "horhA", "joaquin": "wakEn", "juan": "wan", "kubectl": "kUbkutl kUbkontrol", "nginx": "enJineks",
	"nguyen": "win nUen", "niamh": "nEv", "saoirse": "sErSa", "sean": "SWn", "siobhan": "SivWn", "thomas": "tomas", "xavier": "savEer",
}

// soundsAlike is how far apart two spellings sound (soundDistance), and whether they start alike.
func soundsAlike(a, b string) (distance float64, start bool) {
	distance = 2
	for _, x := range readings(a) {
		for _, y := range readings(b) {
			if d := soundDistance(x, y); d < distance {
				distance, start = d, startsAlike(x, y)
			}
		}
	}
	return distance, start
}

func readings(word string) [][]rune {
	w := plainLetters(word)
	var out [][]rune
	for said := range strings.FieldsSeq(irregularSounds[w]) {
		out = append(out, []rune(said))
	}
	if out == nil {
		out = [][]rune{soundsOf(w)}
	}
	return out
}

func soundsOf(w string) []rune {
	for _, s := range silentStarts {
		if strings.HasPrefix(w, s) && vowelRun(w, 2) > 0 {
			w = w[1:]
		}
	}
	if strings.HasSuffix(w, "mb") {
		w = w[:len(w)-1]
	}
	if n := len(w) - 3; n > 1 && strings.HasSuffix(w, "ed") && w[n] != 't' && w[n] != 'd' && w[n] != 'e' {
		w = w[:n+1] + "d" // "clawed"
	}
	plural := len(w) > 4 && strings.HasSuffix(w, "es") && !isVowelLetter(w[len(w)-3]) && strings.IndexByte("sxzh", w[len(w)-3]) < 0
	if plural { // "whales"
		w = w[:len(w)-1]
	}
	var out []rune
	add := func(s string) {
		for _, r := range s {
			if len(out) == 0 || out[len(out)-1] != r {
				out = append(out, r)
			}
		}
	}
	for i := 0; i < len(w); {
		if n := vowelRun(w, i); n > 0 {
			run, end := w[i:i+n], i+n
			switch {
			case run == "e" && end == len(w) && len(out) > 1 && !isVowelSound(out[len(out)-1]):
				// Silent at the end: it only lengthens the vowel before it.
				if v := len(out) - 2; isVowelSound(out[v]) && w[i-1] != w[max(i-2, 0)] {
					out[v] = lengthened(out[v])
				}
			case len(run) == 2 && strings.IndexByte("iyu", run[0]) >= 0 && strings.IndexByte("ao", run[1]) >= 0:
				add(strings.Replace(run, "y", "i", 1)) // two vowels: "Maria", "Brian"
			default:
				out = append(out, vowelSound(run, end == len(w)))
			}
			i = end
			continue
		}
		matched := false
		for _, s := range spelledSounds {
			if !strings.HasPrefix(w[i:], s.letters) {
				continue
			}
			// The vowel of "ce" is read on its own.
			sound, n := s.sound, len(s.letters)
			if last := rune(sound[len(sound)-1]); s.letters[0] == 'c' && n == 2 && isVowelSound(last) || s.letters == "dge" || s.letters == "dgi" {
				n--
				sound = strings.TrimRight(sound, "ei")
			}
			add(sound)
			i, matched = i+n, true
			break
		}
		if matched {
			continue
		}
		c := rune(w[i])
		if c >= 0x80 {
			r := []rune(w[i:])[0]
			add(string(r))
			i += len(string(r))
			continue
		}
		switch c {
		case 'c', 'q':
			add("k")
		case 'x':
			if i == 0 && vowelRun(w, 1) > 0 {
				add("s")
			} else if i == 0 {
				add("eks") // "xterm"
			} else {
				add("ks")
			}
		case 'z':
			add("s")
		case 'j':
			add("J")
		case 'h', 'w', 'y':
			// Heard only before a vowel, and h only after none or a vowel.
			if vowelRun(w, i+1) > 0 && (i == 0 || c != 'h' || vowelRun(w, i-1) > 0) || c == 'w' && strings.HasPrefix(w[i:], "wh") {
				add(string(c))
			}
		default:
			add(string(c))
		}
		i++
	}
	if plural {
		add("s")
	}
	return out
}

func isVowelLetter(c byte) bool { return strings.IndexByte("aeiou", c) >= 0 }

// vowelRun is how many letters from i are one vowel together, 0 when a consonant stands there. w, y
// and gh belong to the vowel before them unless a vowel follows.
func vowelRun(w string, i int) int {
	if i < 0 || i >= len(w) || !isVowelLetter(w[i]) && (w[i] != 'y' || i+1 < len(w) && isVowelLetter(w[i+1]) && i == 0) {
		return 0
	}
	n := 1
	for i+n < len(w) {
		c, followed := w[i+n], i+n+1 < len(w) && isVowelLetter(w[i+n+1])
		switch {
		case isVowelLetter(c), (c == 'w' || c == 'y') && !followed:
			n++
		case strings.HasPrefix(w[i+n:], "gh"):
			return n + 2
		default:
			return n
		}
	}
	return n
}

func lengthened(v rune) rune {
	switch v {
	case 'a':
		return soundAy
	case 'e':
		return soundEe
	case 'i':
		return soundEye
	case 'o':
		return soundOh
	case 'u':
		return soundOo
	}
	return v
}

var vowelSpellings = map[string]rune{
	"ai": soundAy, "ay": soundAy, "ei": soundAy, "ey": soundEe, "eigh": soundAy, "aigh": soundAy,
	"ee": soundEe, "ea": soundEe, "ie": soundEe, "igh": soundEye, "y": 'i',
	"oa": soundOh, "oe": soundOh, "ough": soundOh, "oo": soundOo, "ou": soundOw, "ow": soundOw, "ew": soundOo, "ue": soundOo, "ui": soundOo, "iew": soundOo,
	"au": soundAw, "aw": soundAw, "augh": soundAw,
}

func vowelSound(run string, last bool) rune {
	if last {
		switch run {
		case "y", "i":
			return soundEe
		case "o":
			return soundOh
		case "u":
			return soundOo
		}
	}
	if v, ok := vowelSpellings[run]; ok {
		return v
	}
	return rune(run[0])
}

// nearSounds are the pairs that Whisper takes for each other, with how far apart they still are.
var nearSounds = map[[2]rune]float64{}

func init() {
	for _, group := range []struct {
		cost  float64
		pairs string
	}{
		{0.15, "aA eE iY uU iE eA ei UV WV oW aW OW"},
		{0.3, "oO OV ae ou OU uV oV ao au iA AY wv gJ yJ"},
		{0.4, "bp dt fv gk mn SC CJ SJ sS sC Tt Td Tf Ts"},
		{0.7, "lr Ck Ct"},
	} {
		for pair := range strings.FieldsSeq(group.pairs) {
			r := []rune(pair)
			nearSounds[[2]rune{r[0], r[1]}] = group.cost
			nearSounds[[2]rune{r[1], r[0]}] = group.cost
		}
	}
}

// soundWeight is what it costs to leave a sound out.
func soundWeight(r rune) float64 {
	switch {
	case isVowelSound(r):
		return 0.4
	case strings.ContainsRune("hwy", r):
		return 0.3
	}
	return 0.9
}

func soundChange(a, b rune) float64 {
	if a == b {
		return 0
	}
	if cost, ok := nearSounds[[2]rune{a, b}]; ok {
		return cost
	}
	if isVowelSound(a) && isVowelSound(b) {
		return 0.5
	}
	return 1
}

// soundDistance is how far a is from b: 0 for the same sounds, 1 for nothing in common.
func soundDistance(a, b []rune) float64 {
	var total [2]float64
	for i, sounds := range [][]rune{a, b} {
		for _, r := range sounds {
			total[i] += soundWeight(r)
		}
	}
	if total[0] == 0 || total[1] == 0 {
		return 1
	}
	prev := make([]float64, len(b)+1)
	for j, r := range b {
		prev[j+1] = prev[j] + soundWeight(r)
	}
	for _, x := range a {
		row := make([]float64, len(b)+1)
		row[0] = prev[0] + soundWeight(x)
		for j, y := range b {
			row[j+1] = min(prev[j]+soundChange(x, y), prev[j+1]+soundWeight(x), row[j]+soundWeight(y))
		}
		prev = row
	}
	return min(1, prev[len(b)]/max(total[0], total[1]))
}

// startsAlike reports whether the first sounds are the same or near.
func startsAlike(a, b []rune) bool {
	if len(a) == 0 || len(b) == 0 {
		return false
	}
	if a[0] == 'h' && len(a) > 1 && isVowelSound(b[0]) || b[0] == 'h' && len(b) > 1 && isVowelSound(a[0]) {
		return true // "Akeem", "Hakeem"
	}
	if isVowelSound(a[0]) || isVowelSound(b[0]) {
		return isVowelSound(a[0]) && isVowelSound(b[0])
	}
	return soundChange(a[0], b[0]) <= 0.4
}

// swapped reports the same letters in another order, which is a slip of the fingers ("becuase").
func swapped(a, b string) bool {
	if a == b || len(a) != len(b) {
		return false
	}
	count := map[rune]int{}
	for _, r := range a {
		count[r]++
	}
	for _, r := range b {
		if count[r]--; count[r] < 0 {
			return false
		}
	}
	return true
}

// oneLetterApart reports that one letter changed, came or went.
func oneLetterApart(a, b string) bool {
	x, y := []rune(a), []rune(b)
	if len(x) > len(y) {
		x, y = y, x
	}
	if len(y)-len(x) > 1 || a == b {
		return false
	}
	i := 0
	for i < len(x) && x[i] == y[i] {
		i++
	}
	rest := x[i:]
	if len(x) == len(y) {
		rest = x[i+1:]
	}
	return string(rest) == string(y[i+1:])
}

// letterLost reports that b is a with one letter less, or with one twice.
func letterLost(a, b string) bool {
	twice := len(b) > len(a)
	for i := 1; twice && i < len(b); i++ {
		if b[i] == b[i-1] && b[:i]+b[i+1:] == a {
			return true
		}
	}
	return len(b) < len(a)
}

func hasInnerCapital(word string) bool {
	inner := false
	for i, r := range []rune(word) {
		inner = inner || i > 0 && unicode.IsUpper(r)
	}
	return inner && word != strings.ToUpper(word)
}
