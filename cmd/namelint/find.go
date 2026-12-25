package main

import (
	"fmt"
	"path"
	"regexp"
	"slices"
	"strings"
)

// finder finds old names in a text.
type finder struct {
	// old are the names and what the daemon says of each: "pane.focus.left", "thread.send --id".
	old map[string]string
	// flags are the old arguments, by their command.
	flags map[string][]string
	// prefixes are the beginnings, "pane.focus.", that only old names have: code puts such names
	// together from parts.
	prefixes []string
}

func newFinder(old map[string]string, current []string) *finder {
	f := &finder{old: old, flags: map[string][]string{}}
	for name := range old {
		if cmd, flag, ok := strings.Cut(name, " "); ok {
			f.flags[cmd] = append(f.flags[cmd], flag)
			continue
		}
		for i, r := range name {
			if r != '.' {
				continue
			}
			prefix := name[:i+1]
			if !slices.Contains(f.prefixes, prefix) && !slices.ContainsFunc(current, func(c string) bool { return strings.HasPrefix(c, prefix) }) {
				f.prefixes = append(f.prefixes, prefix)
			}
		}
	}
	return f
}

var (
	// dotted is a name as the registry has it, or the beginning of one that code goes on with.
	dotted = regexp.MustCompile(`[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+\.?`)
	// typed is a command line: what follows the program's name, or a backtick where a text leaves
	// the program's name out.
	typed = regexp.MustCompile("(?:`?code-foundry\"? +|`)([a-z][a-z0-9-]*(?: +[a-z][a-z0-9-]*)+)")
	// now is the new call in what the daemon says of an old one.
	now = regexp.MustCompile("is now `([^` ]+)([^`]*)`")
	// flag is an argument of a command line.
	flag = regexp.MustCompile(`--[a-z][a-z0-9-]*`)
)

// code are the languages in which `tab.next` is also a field of a variable: there a name counts
// in a string and in a comment.
var code = map[string]bool{".go": true, ".ts": true, ".tsx": true, ".js": true, ".mjs": true, ".jsx": true}

// find gives a line for each old name in the text of the file name.
func (f *finder) find(name, text string) []string {
	var out []string
	isCode := code[path.Ext(name)]
	n := 0
	for line := range strings.Lines(text) {
		n++
		told := map[string]bool{}
		say := func(why string) {
			if !told[why] {
				told[why] = true
				out = append(out, fmt.Sprintf("%s:%d: %s; write the call of now, or take this out: the old name is no command any more", name, n, why))
			}
		}
		comment := commentAt(line)
		for _, at := range dotted.FindAllStringIndex(line, -1) {
			word := line[at[0]:at[1]]
			if !starts(line, at[0], isCode && (comment < 0 || at[0] < comment)) {
				continue
			}
			if at[1] < len(line) && (line[at[1]] == '_' || line[at[1]] == '(' && isCode) {
				continue
			}
			if _, other := otherThings[strings.TrimSuffix(word, ".")]; other {
				continue
			}
			f.name(strings.TrimPrefix(word, "keybindings."), line[at[1]:], say)
		}
		for _, at := range typed.FindAllStringSubmatchIndex(line, -1) {
			if isCode && line[at[0]] == '`' && (comment < 0 || at[0] < comment) && delimits(line, at[0]) {
				continue
			}
			words := strings.Fields(line[at[2]:at[3]])
			bare := !strings.Contains(line[at[0]:at[2]], "code-foundry")
			for i := len(words); i > 0; i-- {
				if _, other := otherPrograms[strings.Join(words[:i], " ")]; other && bare {
					break
				}
				// `pane focus left` is typed as it was, whichever part of it is the name.
				if new := now.FindStringSubmatch(f.old[strings.Join(words[:i], ".")]); new != nil && strings.HasPrefix(strings.ReplaceAll(new[1], ".", " ")+new[2], strings.Join(words[:i], " ")) {
					break
				}
				if f.name(strings.Join(words[:i], "."), line[at[3]:], say) {
					break
				}
			}
		}
	}
	return out
}

// name reports word when it is an old name, or a current one that rest gives an old argument.
func (f *finder) name(word, rest string, say func(string)) bool {
	if strings.HasSuffix(word, ".") {
		if slices.Contains(f.prefixes, word) && !strings.HasPrefix(rest, " ") && strings.TrimSpace(rest) != "" {
			say(fmt.Sprintf("no command begins with `%s` any more", word))
			return true
		}
		word = strings.TrimSuffix(word, ".")
	}
	if why, ok := f.old[word]; ok {
		say(why)
		return true
	}
	if len(f.flags[word]) == 0 {
		return false
	}
	// The arguments of this call: up to what ends it.
	if i := strings.IndexAny(rest, "`|;&)"); i >= 0 {
		rest = rest[:i]
	}
	for _, given := range flag.FindAllString(rest, -1) {
		if slices.Contains(f.flags[word], given) {
			say(f.old[word+" "+given])
		}
	}
	return false
}

// inWord is what a longer word has before a name.
var inWord = regexp.MustCompile(`[\w.$/-]`)

// starts says whether a name can begin at i: not in the middle of a longer word, and with quoted
// only as the first word of a string.
func starts(line string, i int, quoted bool) bool {
	if i == 0 {
		return !quoted
	}
	if quoted {
		return strings.IndexByte("\"'`", line[i-1]) >= 0
	}
	return !inWord.MatchString(line[i-1 : i])
}

// commentAt is where a line's comment begins, -1 without one.
func commentAt(line string) int {
	trimmed := strings.TrimLeft(line, " \t")
	if strings.HasPrefix(trimmed, "*") || strings.HasPrefix(trimmed, "/*") {
		return 0
	}
	for i := 0; i+1 < len(line); i++ {
		if line[i] == '/' && line[i+1] == '/' && (i == 0 || line[i-1] != ':') {
			return i
		}
	}
	return -1
}

// delimits says whether the backtick at i begins or ends a string of the code: a template literal,
// a raw string in Go. Its text is prose (`settings file has a syntax error: ${err}`), not a command
// line, which a backtick inside a quoted string, or escaped in a template literal, still quotes.
// Quotes are counted from the start of the line only: a string that a line above began throws the
// count off.
func delimits(line string, i int) bool {
	var in byte
	for j := 0; j < i; j++ {
		switch c := line[j]; {
		case c == '\\':
			j++
		case in == 0 && strings.IndexByte("\"'`", c) >= 0:
			in = c
		case c == in:
			in = 0
		}
	}
	return (in == 0 || in == '`') && (i == 0 || line[i-1] != '\\')
}
