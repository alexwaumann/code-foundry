package dictate

import (
	"regexp"
	"slices"
	"strings"
	"unicode"
)

// applyCode writes the spoken code whose words mean nothing else: flags ("dash dash dry dash
// run"), names with their case said ("camel case user account"), "foo colon colon bar", and a
// path that ends in a file's extension ("src slash main dot rs"). Everything that takes a
// guess ("tilde slash", "dash v", "my underscore variable") is the clean-up model's.
func applyCode(text string, v *Vocabulary) string {
	p := newPhrase(text, v)
	written := false
	for i := 0; i < len(p.words); i++ {
		for _, read := range []func(phrase, int) (string, int){readFlag, readCased, readMergedCase, readScoped, readPath} {
			if code, end := read(p, i); end > 0 {
				p.replace(i, end, code)
				written = true
				break
			}
		}
	}
	if !written {
		return text
	}
	// The full stop of a phrase that is one piece of code is Whisper's, not the code's.
	if len(p.words) == 1 && p.gaps[0] == "" && strings.TrimSpace(p.gaps[1]) == "." {
		p.gaps[1] = ""
	}
	return p.String()
}

// connectors are the words for the characters that join code.
var connectors = map[string]string{"dash": "-", "hyphen": "-", "underscore": "_", "dot": ".", "slash": "/"}

// isName reports whether a word can be a name in code: letters and digits, and not a word that
// only holds a sentence together or names a character.
func isName(word string) bool {
	word = strings.ToLower(word)
	if functionWords[word] || connectors[word] != "" || word == "colon" {
		return false
	}
	return hasNameRunes(word)
}

func hasNameRunes(word string) bool {
	return strings.IndexFunc(word, func(r rune) bool { return !isWordRune(r) && r != '-' && r != '_' }) < 0
}

// nameAt is isName for the word at i. A term is a name whatever it says, if it is one word.
func (p phrase) nameAt(i int) bool {
	return p.terms[i] != "" && hasNameRunes(p.words[i]) || isName(p.words[i])
}

// severalAt reports a term of several words at i, which no code can have in it.
func (p phrase) severalAt(i int) bool {
	return p.terms[i] != "" && strings.ContainsAny(p.words[i], " \t")
}

// readFlag reads "dash dash dry dash run". A word follows each further "dash", so the flag ends
// at the first word with no "dash" before it.
func readFlag(p phrase, i int) (string, int) {
	if p.word(i) != "dash" || p.word(i+1) != "dash" || !p.spaced(i+1) || connectors[p.word(i-1)] != "" {
		return "", 0
	}
	first := i + 2
	goesOn := func(at int) bool {
		return p.word(at+1) == "dash" && p.spaced(at+1) && p.spaced(at+2) && connectors[p.word(at+2)] == "" && !p.severalAt(at+2)
	}
	if first >= len(p.words) || connectors[p.word(first)] != "" || p.severalAt(first) {
		return "", 0
	}
	// "Pass dash dash. Dry dash run." is one flag still; "ends in dash dash. Then" is none.
	if !p.nameAt(first) && !goesOn(first) || !p.spaced(first) && (!goesOn(first) || strings.Trim(p.gaps[first], " ,.") != "") {
		return "", 0
	}
	flag, end := "--"+flagWord(p.words[first]), first+1
	for goesOn(end - 1) {
		flag += "-" + flagWord(p.words[end+1])
		end += 2
	}
	return flag, end
}

func flagWord(word string) string {
	if isTitled(word) {
		return strings.ToLower(word)
	}
	return word
}

// readScoped reads "foo colon colon bar", as often as it goes on.
func readScoped(p phrase, i int) (string, int) {
	code, end := codeStart(p, i), i+1
	for p.word(end) == "colon" && p.word(end+1) == "colon" && p.spaced(end) && p.spaced(end+1) && p.spaced(end+2) && p.word(end+2) != "colon" {
		code += "::" + p.words[end+2]
		end += 3
	}
	if end == i+1 || !p.nameAt(i) && !p.severalAt(i) {
		return "", 0
	}
	return code, end
}

// fileExtension is what a path must end in to be read without a model.
var fileExtension = regexp.MustCompile(`^(c|cc|cpp|css|csv|go|h|html|java|js|json|jsx|kt|lock|lua|md|mjs|mod|php|plist|proto|py|rb|rs|scss|sh|sql|sum|svg|swift|toml|ts|tsx|txt|xml|yaml|yml|zig|zsh)$`)

// readPath reads "src slash main dot rs": a slash first, and a file's extension at the end.
// Whisper may have written the last dot itself ("src slash main.rs").
func readPath(p phrase, i int) (string, int) {
	if p.word(i+1) != "slash" || !p.nameAt(i) {
		return "", 0
	}
	code, best, end := codeStart(p, i), "", 0
	for at := i + 1; at+1 < len(p.words); at += 2 {
		sign := connectors[p.word(at)]
		if sign == "" || !p.spaced(at) || !p.spaced(at+1) {
			break
		}
		name, ext, dotted := strings.Cut(p.words[at+1], ".")
		if !isName(name) && (p.terms[at+1] == "" || !hasNameRunes(name)) {
			break
		}
		code += sign + p.words[at+1]
		if sign == "." {
			ext, dotted = name, true
		}
		if dotted && fileExtension.MatchString(strings.ToLower(ext)) {
			if sign == "." || p.terms[at+1] == "" {
				code = code[:len(code)-len(ext)] + strings.ToLower(ext)
			}
			best, end = code, at+2
		} else if dotted && sign != "." {
			break
		}
	}
	return best, end
}

// codeStart is the word at i as code starts with it: a sentence's capital is not the code's, but a
// term's is.
func codeStart(p phrase, i int) string {
	if p.terms[i] != "" {
		return p.terms[i]
	}
	if isTitled(p.words[i]) && p.startsSentence(i) {
		return strings.ToLower(p.words[i])
	}
	return p.words[i]
}

// cases are the spoken names of a case.
var cases = map[string]func(words []string) string{
	"camel":    func(w []string) string { return w[0] + strings.Join(capitalizeAll(w[1:]), "") },
	"pascal":   func(w []string) string { return strings.Join(capitalizeAll(w), "") },
	"snake":    func(w []string) string { return strings.Join(w, "_") },
	"kebab":    func(w []string) string { return strings.Join(w, "-") },
	"constant": func(w []string) string { return strings.ToUpper(strings.Join(w, "_")) },
}

func capitalizeAll(words []string) []string {
	out := make([]string, len(words))
	for i, w := range words {
		out[i] = capitalized(w)
	}
	return out
}

// maxCasedWords is the most words a cased name takes. More than that in one breath is a
// sentence about a case, so all of it stays.
const maxCasedWords = 5

var (
	// A case is talked about, not applied, after one of these ("the camel case version"),
	beforeNamedCase = wordSet(`a an the this that these those my your his her its our their no not any some both either neither every`)
	// when what follows starts with one of these ("camel case looks better"),
	notCasedName = wordSet(`
		always also again already better conversion convention every everywhere everything except except
		here instead internally just last least more most mostly much naming never next now only
		please rather really since so sometimes style styled there though today too unless until using usually
		variable vs versus very worse`)
	// or has one of these in it ("camel case table names").
	namesOfNames = wordSet(`
		arguments attributes classes columns constants conventions fields files filenames folders functions identifiers
		keys methods names params parameters properties tables tokens variables`)
	// afterCasedName ends a name, besides the small words and punctuation that do.
	afterCasedName = wordSet(`please instead now then too also everywhere throughout again`)
	// idWords may follow "by" inside a name: "get user by id".
	idWords = wordSet(`id name key email slug index type date user path url`)
)

// readCased reads "snake case user account": the name goes on to the first punctuation or
// small word ("get user name and run it"), and is two words at least.
func readCased(p phrase, i int) (string, int) {
	write := cases[p.word(i)]
	if write == nil || p.word(i+1) != "case" || !p.spaced(i+1) || beforeNamedCase[p.word(i-1)] && p.spaced(i) {
		return "", 0
	}
	start := i + 2
	end := start
	var name []string
	for ; p.spaced(end); end++ {
		if p.terms[end] != "" {
			words := strings.Fields(strings.ToLower(p.words[end]))
			if slices.ContainsFunc(words, func(w string) bool { return !hasNameRunes(w) }) {
				break
			}
			name = append(name, words...)
			continue
		}
		word := p.word(end)
		by := word == "by" && end > start && p.spaced(end+1) && idWords[p.word(end+1)]
		if !by && !isName(word) || afterCasedName[word] || cases[word] != nil && p.word(end+1) == "case" {
			break
		}
		if namesOfNames[word] {
			return "", 0
		}
		name = append(name, word)
	}
	if len(name) < 2 || len(name) > maxCasedWords || notCasedName[name[0]] {
		return "", 0
	}
	// "camel case reads better": a verb, where "class name" is a name.
	if strings.HasSuffix(name[0], "s") && !strings.HasSuffix(name[0], "ss") || strings.HasSuffix(name[0], "ly") {
		return "", 0
	}
	return write(name), end
}

// mergedCase is a name whose case Whisper has written itself: "camelCaseGetUserById". It also
// writes "camelcase" for the case's own two words.
var mergedCase = regexp.MustCompile(`^([Cc]amel|[Pp]ascal|[Ss]nake|[Kk]ebab|[Cc]onstant)([Cc]ase)((?:[A-Z][a-z0-9]*)*)$`)

// readMergedCase is readCased for such a word, taken apart again.
func readMergedCase(p phrase, i int) (string, int) {
	m := mergedCase.FindStringSubmatch(p.words[i])
	if m == nil || p.terms[i] != "" {
		return "", 0
	}
	apart := []string{m[1], m[2]}
	for _, r := range m[3] {
		if unicode.IsUpper(r) {
			apart = append(apart, "")
		}
		apart[len(apart)-1] += string(r)
	}
	between := make([]string, len(apart)-1)
	for n := range between {
		between[n] = " "
	}
	q := phrase{
		words: slices.Concat(p.words[:i], apart, p.words[i+1:]),
		gaps:  slices.Concat(p.gaps[:i+1], between, p.gaps[i+1:]),
		terms: slices.Concat(p.terms[:i], make([]string, len(apart)), p.terms[i+1:]),
	}
	code, end := readCased(q, i)
	if end == 0 || end < i+len(apart) {
		return "", 0
	}
	return code, end - len(between)
}
