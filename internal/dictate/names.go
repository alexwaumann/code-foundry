package dictate

import (
	"cmp"
	"path"
	"slices"
	"strings"
	"unicode"
)

// A project's names reach Whisper in two steps. The daemon reads them where they are and sends the
// words that might be one (CandidateNames); the engine, which has the model to ask, picks the few
// worth it (pickNames).

// NameSources is where a project's names come from.
type NameSources struct {
	// Titles and Branches are its threads', the last one worked in first.
	Titles, Branches []string
	// Files are paths of its files, in any order.
	Files []string
}

const (
	// maxCandidates bounds what the engine looks at.
	maxCandidates = 2000
	// maxNames is how many names prime Whisper: more changed more ordinary sentences.
	maxNames = 16
	// minName is a name's least length. Shorter ones sound like something else.
	minName = 4
	// maxName is its most, which leaves out what is no word at all.
	maxName = 24
	// minFiles is in how many files' names a word must be to be one of the project's.
	minFiles = 3
)

// CandidateNames is the single words of a project's names that might be worth telling Whisper
// about, the best first: its threads', then its files' by how many have them. Never a whole name:
// "ComposerDictation" would turn ordinary speech into the name of a file.
func CandidateNames(src NameSources) []string {
	var out []string
	taken := map[string]bool{}
	take := func(w string) {
		if key := strings.ToLower(w); !taken[key] && len(out) < maxCandidates {
			taken[key] = true
			out = append(out, w)
		}
	}
	for i := range max(len(src.Titles), len(src.Branches)) {
		if i < len(src.Titles) {
			for _, w := range nameWords(src.Titles[i]) {
				take(w)
			}
		}
		if i < len(src.Branches) {
			for _, w := range nameWords(src.Branches[i]) {
				take(strings.ToLower(w))
			}
		}
	}
	files := map[string]int{}
	for _, f := range src.Files {
		seen := map[string]bool{}
		for _, w := range nameWords(path.Base(f)) {
			if w = strings.ToLower(w); !seen[w] {
				seen[w] = true
				files[w]++
			}
		}
	}
	words := make([]string, 0, len(files))
	for w, n := range files {
		if n >= minFiles {
			words = append(words, w)
		}
	}
	slices.SortFunc(words, func(a, b string) int {
		return cmp.Or(cmp.Compare(files[b], files[a]), strings.Compare(a, b))
	})
	for _, w := range words {
		take(w)
	}
	return out
}

// lexicon says what is an ordinary word, given in lower case.
type lexicon struct {
	// english is what the language has.
	english func(string) bool
	// known is what Whisper has a token of its own for.
	known func(string) bool
}

// pickNames is the candidates worth priming Whisper with, the best first: none that English has or
// Whisper knows, and none that is two such words written together. "xterm" and "Kowalczyk", never
// "composer", "sidebar" or "prtask", which people mean as the words they are
// (docs/notes/dictation-vocabulary.md).
func pickNames(candidates []string, lex lexicon) []string {
	var out []string
	for _, w := range candidates {
		if len(out) == maxNames {
			break
		}
		if n := len([]rune(w)); n < minName || n > maxName {
			continue
		}
		if key := strings.ToLower(w); !lex.ordinary(key) && !lex.compound(key) {
			out = append(out, w)
		}
	}
	return out
}

func (l lexicon) ordinary(w string) bool {
	return inflected(w, func(w string) bool { return jargon[w] || l.english(w) || l.known(w) })
}

// compound reports two words written as one.
func (l lexicon) compound(w string) bool {
	// The list has many short words that nobody says, and Whisper's tokens many that are none.
	word := func(p string) bool {
		english, known := l.english(p), l.known(p)
		return jargon[p] || english && known || len(p) >= 4 && (english || known)
	}
	part := func(p string) bool { return spokenParts[p] || len(p) >= 3 && inflected(p, word) }
	for i := 2; i+2 <= len(w); i++ {
		if part(w[:i]) && part(w[i:]) {
			return true
		}
	}
	return false
}

// nameWords are the parts of text that could be a name: runs of letters, long enough, next to no
// digit (a hash, a version). "xtermTheme" is two.
func nameWords(text string) []string {
	var out []string
	runes := []rune(text)
	for i := 0; i < len(runes); {
		if !isWordRune(runes[i]) {
			i++
			continue
		}
		start, digits := i, false
		for ; i < len(runes) && isWordRune(runes[i]); i++ {
			if i > start && unicode.IsUpper(runes[i]) && unicode.IsLower(runes[i-1]) {
				break
			}
			digits = digits || !unicode.IsLetter(runes[i])
		}
		if w := string(runes[start:i]); !digits && len(runes[start:i]) >= minName {
			out = append(out, w)
		}
	}
	return out
}

// jargon are words of programming in every project that Whisper has no token for. It writes them its
// own way, which file names, all in small letters, would only spoil ("GitHub").
var jargon = wordSet(`
	ansi args async autocomplete checkbox citations codebase conftest ctrl darwin dockerfile dotenv esbuild eslint eval favicon
	filesystem frontend gemfile gitignore github gitlab golang goto graphql grpc html inline javascript jetbrains json
	jsonl jsonrpc kubernetes localhost macos makefile metadata middleware mkdir monorepo mutex mysql nginx npmrc oauth
	onboarding param params postgres postgresql prefetch prettierrc readme redux refactor regex regexp repo repos
	rustc stderr stdin stdlib stdout stylesheet subdir subprocess sqlite svelte symlink tailwind testdata timestamp todo
	toml toolchain tooltip tsconfig typescript ubuntu uuid validator vite vscode wasm webhook webpack webp websocket
	whitespace woff xcode xhtml yaml`)

// inflected reports an English word, also as a plural, a past or an "ing" of one.
func inflected(w string, known func(string) bool) bool {
	if known(w) {
		return true
	}
	for _, e := range []struct{ end, base string }{
		{"'s", ""}, {"s", ""}, {"es", ""}, {"ies", "y"}, {"ed", ""}, {"ed", "e"}, {"ied", "y"}, {"ing", ""}, {"ing", "e"},
		{"er", ""}, {"er", "e"}, {"ers", ""}, {"ers", "e"}, {"able", ""}, {"able", "e"}, {"ly", ""}, {"ness", ""}, {"ization", "ize"},
	} {
		stem, ok := strings.CutSuffix(w, e.end)
		if !ok || len(stem) < 2 {
			continue
		}
		if known(stem + e.base) {
			return true
		}
		if n := len(stem); e.base == "" && n > 2 && stem[n-1] == stem[n-2] && known(stem[:n-1]) {
			return true // "pinned"
		}
	}
	for _, before := range []string{"un", "re", "pre", "non", "sub", "auto", "multi", "over", "de", "dis", "mis"} {
		if rest, ok := strings.CutPrefix(w, before); ok && len(rest) >= minName && inflected(rest, known) {
			return true
		}
	}
	return false
}

// spokenParts are short parts that are no English word and that people say as one.
var spokenParts = wordSet("pr ui ux ws fs db id go js ts gh ai ci qa os ip vm in on up to of no my by do api sdk ops cli gui url app lib op bg")
