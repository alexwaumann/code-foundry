package cleanup

import (
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode"
)

// Passes over the whole text once its lines are written: addresses and file names the
// recogniser wrote by half, which the model does not tag as spoken.

const (
	openMarks  = "([{\"'\u201c\u2018"
	closeMarks = ",.?!;:)]}\"'\u201d\u2019"
)

var (
	// A dotted name, "at" and a domain, on one line: "Alex.smith at example.com".
	halfEmailRE = regexp.MustCompile(`([A-Za-z][A-Za-z0-9_-]*(?:\.[A-Za-z][A-Za-z0-9_-]*)+)[ \t]+[Aa][Tt][ \t]+` +
		`([A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:(?:\.|[ \t]+[Dd][Oo][Tt][ \t]+)[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+)`)
	spokenDotRE   = regexp.MustCompile(`[ \t]+[Dd][Oo][Tt][ \t]+`)
	emailHandleRE = regexp.MustCompile(`\b([A-Za-z]+)\.([A-Za-z]{4,})@[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?`)

	// The top-level domains of addresses, without those that are a source file's extension.
	emailTLDs = setOf("com org net io dev ai co app edu gov ly gg xyz me uk ca de fr jp us au eu nl ch se nz in br es it info biz")
	// What a dotted name ends in when it is a file or a site, not a person.
	notPersons = setOf("rs ts tsx js jsx py go sh zsh so md mdx json jsonl ndjson toml yaml yml txt html css scss sql " +
		"swift kt java rb php cpp hpp c h wgsl onnx gguf plist xcprivacy proto graphql tf nix lua zig csv xml pdf png jpg " +
		"jpeg svg gif mp3 mp4 wav zip tar gz dmg pkg app exe dll log env lock bak tmp cfg ini conf com org net io dev ai " +
		"edu gov xyz gg")
)

func finish(text string, terms Terms) string {
	return joinFileNames(alignHandles(joinHalfEmails(text)), terms)
}

// joinHalfEmails writes "Alex.smith at example.com" as alex.smith@example.com. "billing.ts
// at github.com" and "look at example.com" stay.
func joinHalfEmails(text string) string {
	var out strings.Builder
	last := 0
	for _, m := range halfEmailRE.FindAllStringSubmatchIndex(text, -1) {
		start, end := m[0], m[1]
		before, some := lastRune(text[:start])
		if some && !unicode.IsSpace(before) && !strings.ContainsRune(openMarks, before) {
			continue
		}
		after, some := firstRune(text[end:])
		if some && !unicode.IsSpace(after) && !strings.ContainsRune(closeMarks, after) {
			continue
		}
		name := strings.ToLower(text[m[2]:m[3]])
		domain := strings.ToLower(spokenDotRE.ReplaceAllString(text[m[4]:m[5]], "."))
		parts := strings.Split(name, ".")
		initials := !slices.ContainsFunc(parts, func(p string) bool { return len(p) >= 2 }) // "a.m."
		if initials || notPersons.has(parts[len(parts)-1]) || !emailTLDs.has(domain[strings.LastIndexByte(domain, '.')+1:]) {
			continue
		}
		out.WriteString(text[last:start] + name + "@" + domain)
		last = end
	}
	return out.String() + text[last:]
}

// isName reports a word written as a name: a capital and at least n-1 small letters.
func isName(word string, n int) bool {
	r, ok := firstRune(word)
	return ok && unicode.IsUpper(r) && all(word[len(string(r)):], unicode.IsLower) && len([]rune(word)) >= n
}

// alignHandles spells the surname in an address as the one of the same person in the text,
// when they are one letter apart: "Elena Morales … elena.morals@example.com".
func alignHandles(text string) string {
	if !strings.Contains(text, "@") {
		return text
	}
	type name struct{ first, last string }
	var names []name
	words := strings.Fields(text)
	for i := 0; i+1 < len(words); i++ {
		first := strings.TrimLeft(words[i], openMarks)
		last := strings.TrimRight(words[i+1], closeMarks)
		last = strings.TrimSuffix(strings.TrimSuffix(last, "'s"), "’s")
		if isName(first, 3) && isName(last, 4) {
			names = append(names, name{strings.ToLower(first), strings.ToLower(last)})
		}
	}
	var out strings.Builder
	end := 0
	for _, m := range emailHandleRE.FindAllStringSubmatchIndex(text, -1) {
		first, last := strings.ToLower(text[m[2]:m[3]]), text[m[4]:m[5]]
		if slices.Contains(names, name{first, strings.ToLower(last)}) {
			continue
		}
		found, several := "", false
		for _, n := range names {
			if n.first == first && editDistance(strings.ToLower(last), n.last) == 1 {
				several = several || found != "" && found != n.last
				found = n.last
			}
		}
		if found == "" || several {
			continue
		}
		switch {
		case last == strings.ToUpper(last):
			found = strings.ToUpper(found)
		case isName(last, 1):
			found = recase(found, caseCapFirst)
		}
		out.WriteString(text[end:m[4]] + found)
		end = m[5]
	}
	return out.String() + text[end:]
}

func editDistance(a, b string) int {
	left, right := []rune(a), []rune(b)
	row := make([]int, len(right)+1)
	for j := range row {
		row[j] = j
	}
	for i, l := range left {
		diagonal := row[0]
		row[0] = i + 1
		for j, r := range right {
			cost := diagonal
			if l != r {
				cost++
			}
			diagonal = row[j+1]
			row[j+1] = min(row[j+1]+1, row[j]+1, cost)
		}
	}
	return row[len(right)]
}

const (
	openCodeMarks  = openMarks + "`"
	closeCodeMarks = closeMarks + "`"
)

var (
	// The extensions of source and configuration files, without those that are English words.
	fileExtensions = setOf("c cpp css env gguf go graphql h hpp html java js json jsonl jsx kt lock lua md mdx ndjson " +
		"nix onnx plist proto py rb rs scss sh sql swift tf toml ts tsx wgsl xcprivacy yaml yml zig zsh")
	fileMiddles = setOf("config d gen generated min module pb spec stories test") // of types.d.ts
	notFiles    = setOf("a all also am an and any are as at be been big black blue both but by can connect could did do " +
		"does each eight even every five for four from get got green had has have he her here him his how if in into is it " +
		"its just let little may me might must my nine no nor not of on one only onto or our over polka put red say see set " +
		"seven she should single six small so some ten than that the their them then there these they this those three tiny " +
		"to too two under up us use very was we were what when where white who why will with would yet you your")
	fileNameRE = regexp.MustCompile(`^(?:[A-Za-z0-9_./-]+/)?([A-Za-z0-9_][A-Za-z0-9_.-]{0,62}[A-Za-z0-9])$`)
	versionRE  = regexp.MustCompile(`^[0-9]{1,4}(?:\.[0-9]{1,4})?$`)
)

// gapped is a word with the spaces before it.
type gapped struct{ gap, word string }

func splitGapped(line string) []gapped {
	var out []gapped
	for line != "" {
		at := len(line) - len(strings.TrimLeft(line, " \t"))
		end := len(line)
		if n := strings.IndexAny(line[at:], " \t"); n >= 0 {
			end = at + n
		}
		out = append(out, gapped{line[:at], line[at:end]})
		line = line[end:]
	}
	return out
}

// joinFileNames writes "main dot rs" as main.rs and "v two dot one" as v2.1, but for a term that is
// spelled like one ("Main Dot Go").
func joinFileNames(text string, terms Terms) string {
	if !strings.Contains(strings.ToLower(text), "dot") {
		return text
	}
	lines := strings.Split(text, "\n")
	for i, line := range lines {
		words := splitGapped(line)
		var out strings.Builder
		for len(words) > 0 {
			joined, n := terms.leading(words)
			if n == 0 {
				joined, n = joinVersion(words)
			}
			if n == 0 {
				joined, n = joinExtension(words)
			}
			if n == 0 {
				joined, n = words[0].word, 1
			}
			out.WriteString(words[0].gap + joined)
			words = words[n:]
		}
		lines[i] = out.String()
	}
	return strings.Join(lines, "\n")
}

// plainAt is word i when it follows its neighbour after one space and opens no quote or
// bracket, cut into itself and the marks after it.
func plainAt(words []gapped, i int) (word, marks string, ok bool) {
	if i >= len(words) || words[i].gap != " " || startsWithAny(words[i].word, openCodeMarks) {
		return "", "", false
	}
	word = strings.TrimRight(words[i].word, closeCodeMarks)
	return word, words[i].word[len(word):], word != ""
}

func isDot(words []gapped, i int) bool {
	return i < len(words) && words[i].gap == " " && strings.EqualFold(words[i].word, "dot")
}

func cutOpen(word string) (marks, rest string) {
	rest = strings.TrimLeft(word, openCodeMarks)
	return word[:len(word)-len(rest)], rest
}

// versionNumber reads the number of a version at word i, in digits or in words; n is how
// many words it takes.
func versionNumber(words []gapped, i int) (number, marks string, n int) {
	word, marks, ok := plainAt(words, i)
	switch {
	case !ok:
		return "", "", 0
	case versionRE.MatchString(word):
		return word, marks, 1
	}
	word = strings.ToLower(word)
	if ten, ok := tens[word]; ok && marks == "" {
		if next, nextMarks, ok := plainAt(words, i+1); ok {
			if v := ones[strings.ToLower(next)]; v >= 1 && v <= 9 {
				return strconv.FormatUint(ten+v, 10), nextMarks, 2
			}
		}
	}
	ten, one, both := strings.Cut(word, "-")
	v, ok := ones[word]
	switch {
	case both && tens[ten] > 0 && ones[one] >= 1 && ones[one] <= 9:
		v = tens[ten] + ones[one]
	case tens[word] > 0:
		v = tens[word]
	case !ok:
		return "", "", 0
	}
	return strconv.FormatUint(v, 10), marks, 1
}

func joinVersion(words []gapped) (string, int) {
	open, head := cutOpen(words[0].word)
	var out string
	n := 1
	rest, short := strings.CutPrefix(strings.ToLower(head), "v")
	switch {
	case short && rest == "", strings.EqualFold(head, "version"):
		number, marks, took := versionNumber(words, 1)
		if took == 0 || marks != "" {
			return "", 0
		}
		if rest != "" {
			head += " "
		}
		out, n = head+number, 1+took
	case short && versionRE.MatchString(rest):
		out = head
	default:
		return "", 0
	}
	dots := 0
	for marks := ""; dots < 3 && marks == "" && isDot(words, n); dots++ {
		number, after, took := versionNumber(words, n+1)
		if took == 0 {
			break
		}
		marks = after
		out += "." + number + marks
		n += 1 + took
	}
	if dots == 0 {
		return "", 0
	}
	return open + out, n
}

func joinExtension(words []gapped) (string, int) {
	open, stem := cutOpen(words[0].word)
	if !isFileStem(stem) || !isDot(words, 1) {
		return "", 0
	}
	if middle, marks, ok := plainAt(words, 2); ok && marks == "" && isDot(words, 3) {
		if middle = strings.ToLower(middle); fileMiddles.has(middle) {
			if ext, n := extensionAt(words, 4); n > 0 {
				return open + stem + "." + middle + "." + ext, n
			}
		}
	}
	ext, n := extensionAt(words, 2)
	return open + stem + "." + ext, n
}

// extensionAt is the file extension at word i with the marks after it, and how many words
// there are with it. The "app" of "my app dot dev dot com" is none: a domain goes on.
func extensionAt(words []gapped, i int) (string, int) {
	ext, marks, ok := plainAt(words, i)
	ext = strings.ToLower(ext)
	if !ok || !fileExtensions.has(ext) {
		return "", 0
	}
	if tld, _, ok := plainAt(words, i+2); marks == "" && isDot(words, i+1) && ok && emailTLDs.has(strings.ToLower(tld)) {
		return "", 0
	}
	return ext + marks, i + 1
}

func isFileStem(stem string) bool {
	m := fileNameRE.FindStringSubmatch(stem)
	return m != nil && !strings.Contains(stem, "..") && strings.IndexFunc(m[1], isASCIILetter) >= 0 &&
		!notFiles.has(strings.ToLower(m[1]))
}
