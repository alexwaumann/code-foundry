package cleanup

import (
	"strings"
	"unicode"
	"unicode/utf8"
)

// atom is one thing the model tags: a word with its ASCII punctuation, or a single CJK
// character or full-width mark. Dashes between words belong to the gap after the word
// before them; links, e-mail addresses and leading command-line flags are never cut.
type atom struct {
	core string
	gap  string // the white space and dashes after it
}

// atoms are a line cut into atoms, losing nothing: lead and then each core and gap is the
// line again.
type atoms struct {
	lead  string
	items []atom
}

func cjk(r rune) bool {
	return r >= 0x3400 && r <= 0x4dbf || r >= 0x4e00 && r <= 0x9fff || r >= 0xf900 && r <= 0xfaff ||
		r >= 0x20000 && r <= 0x323af || r >= 0x3000 && r <= 0x303f || r >= 0xff01 && r <= 0xff60 ||
		r >= 0xffe0 && r <= 0xffee
}

func hasCJK(s string) bool { return strings.IndexFunc(s, cjk) >= 0 }

func isDash(r rune) bool { return r == '—' || r == '–' }

func cut(line string) atoms {
	first := strings.IndexFunc(line, func(r rune) bool { return !unicode.IsSpace(r) })
	if first < 0 {
		return atoms{lead: line}
	}
	out := atoms{lead: line[:first]}
	for pos := first; pos < len(line); {
		start := pos
		pos = coreEnd(line, pos)
		end := pos
		pos = gapEnd(line, pos)
		out.items = append(out.items, atom{core: line[start:end], gap: line[end:pos]})
	}
	return out
}

// coreEnd is where the atom that starts at pos ends.
func coreEnd(line string, pos int) int {
	end := len(line)
	if n := strings.IndexFunc(line[pos:], unicode.IsSpace); n >= 0 {
		end = pos + n
	}
	token := line[pos:end]
	if strings.Contains(token, "://") || strings.Contains(token, "@") || strings.HasPrefix(token, "--") {
		return end
	}
	r, n := utf8.DecodeRuneInString(token)
	pos += n
	if cjk(r) {
		return pos
	}
	for pos < end {
		r, n := utf8.DecodeRuneInString(line[pos:])
		if cjk(r) || isDash(r) || strings.HasPrefix(line[pos:], "--") {
			break
		}
		pos += n
	}
	return pos
}

// gapEnd is where the white space and dashes that start at pos end.
func gapEnd(line string, pos int) int {
	start := pos
	for pos < len(line) {
		r, n := utf8.DecodeRuneInString(line[pos:])
		if !unicode.IsSpace(r) && !isDash(r) {
			if pos != start || !strings.HasPrefix(line[pos:], "--") {
				break
			}
			n = 2
		}
		pos += n
	}
	return pos
}

func (a atoms) cores() []string {
	out := make([]string, len(a.items))
	for i, it := range a.items {
		out[i] = it.core
	}
	return out
}

// modelWords are the atoms as the model reads them: with the dash that follows, if any.
func (a atoms) modelWords() []string {
	out := make([]string, len(a.items))
	for i, it := range a.items {
		out[i] = it.core + strings.TrimRightFunc(it.gap, unicode.IsSpace)
	}
	return out
}
