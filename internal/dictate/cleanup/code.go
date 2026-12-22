package cleanup

import (
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"
)

// The grammar of what the model tagged as code: words joined at their spoken marks
// (foo_bar, src/main.rs, --dry-run, foo::bar) and spoken identifiers (useState, getUserById,
// "camel case foo bar"). Prose the model took for code ("tuple variant", "extra slash icon",
// "dot product") has no mark or no identifier's shape, and stays as it was heard.

var (
	codeMarkRE   = regexp.MustCompile(`[_/\-.:@#=~+]`)
	identifierRE = regexp.MustCompile(`^[a-z][a-z0-9]*$`)

	codeMarks = table[string](
		"dot", ".", "slash", "/", "backslash", `\`, "colon", ":", "dash hyphen minus", "-", "underscore", "_",
		"plus", "+", "hash", "#", "equals", "=", "ampersand", "&", "tilde", "~",
	)
	// What follows a mark's name when the mark itself is talked about: "slash command".
	markNouns = setOf("badge badges button buttons char character characters chars command commands delimiter " +
		"delimiters glyph glyphs icon icons key keys literal literals mark marks menu menus operator operators pill " +
		"pills prefix prefixes prompt prompts separator separators shortcut shortcuts sign signs stroke strokes " +
		"suffix suffixes symbol symbols syntax token tokens")
	// What stands before a slash that is talked about: "a trailing slash".
	slashAdjectives = setOf("a an bare broken double duplicate extra leading literal missing my our random single " +
		"stray that the these this those trailing unexpected weird your")
	dotNouns = setOf("matrices matrix notation notations pitch plot plots product products")
	// The files and extensions a dot may start: .env, .rs.
	dotted = setOf("bashrc cargo clangd config cpp css csv dockerignore editorconfig env eslintrc gguf git " +
		"gitattributes github gitignore gitmodules go gz hpp htaccess html ini java js json jsx kt local lock log lua " +
		"mailmap md mjs mp3 mp4 nix npmrc nvmrc onnx pdf php png prettierrc py rb rs rustfmt scss sh sql ssh svg swift " +
		"tar toml ts tsx txt vimrc wasm wav webp xml yaml yml zig zip zshrc")
	// Words no spoken identifier has, unless "camel case" announced it.
	notInCamel = setOf("a already also although am an and are at be because been being but can could did do does even " +
		"had have he her him his how i its just may me might must my no nor not only or our really shall she should so " +
		"still that the their them these they this those though unless until us very was we were what when where " +
		"whether which while who whom whose why will would yet you your")
	// Words after "camel case" when camel case is talked about.
	afterCamelCase = setOf("a an and are because but could for if in of or should that the this versus vs was were " +
		"when where which while will with without would")
	hooks = setOf("atom auth callback context debug deferred dispatch effect field focus form history hover id " +
		"imperative knobs locale location memo motion mutation navigate optimistic params portal query reducer ref " +
		"route router selector signal spring state store theme transition")
	caseStyles = setOf("camel snake kebab pascal title upper lower")
	accessed   = setOf("attribute immediate interval item property state timeout")
	finders    = setOf("get find fetch load select query delete remove lookup filter sort group")
	events     = setOf("blur change click close focus input keydown keypress keyup mousedown mousemove mouseup press submit")
	devices    = setOf("key mouse pointer touch")
	motions    = setOf("down enter leave move press up")
)

// writeCode writes "foo underscore bar" as foo_bar and "use state" as useState.
func writeCode(words []string) (string, bool) {
	raw := make([]string, 0, len(words))
	for _, w := range words {
		if norm(w) != "" {
			raw = append(raw, w)
		}
	}
	n := norms(raw)
	pieces, marks := codePieces(n)
	if marks > 0 {
		return joinCode(pieces, marks)
	}
	skip := 0
	switch {
	case wordAt(n, 0) == "camel" && wordAt(n, 1) == "case":
		skip = 2
	case wordAt(n, 0) == "lower" && wordAt(n, 1) == "camel" && wordAt(n, 2) == "case":
		skip = 3
	case wordAt(n, 0) == "camelcase":
		skip = 1
	}
	if skip > 0 {
		if !mayBeCamel(n[skip:]) || afterCamelCase.has(n[skip]) {
			return "", false
		}
	} else if !isCamel(raw, n) {
		return "", false
	}
	return camelCase(raw[skip:], n[skip:]), true
}

// piece is a word or a mark of spoken code.
type piece struct {
	text string
	mark bool
}

func codePieces(n []string) (pieces []piece, marks int) {
	slash := false
	for _, w := range n {
		slash = slash || w == "slash"
	}
	for i := 0; i < len(n); i++ {
		p := piece{text: n[i]}
		next := wordAt(n, i+1)
		switch {
		case n[i] == "forward" && next == "slash":
			p = piece{"/", true}
			i++
		case n[i] == "colon" && next == "colon":
			p = piece{"::", true}
			i++
		case i == 0 && n[i] == "at" && slash: // "at slash components"
			p = piece{"@", true}
		case codeMarks[n[i]] != "":
			p = piece{codeMarks[n[i]], true}
		}
		if p.mark {
			marks++
		}
		pieces = append(pieces, p)
	}
	return pieces, marks
}

// joinCode writes pieces as one, when they are code and no talk about a mark.
func joinCode(pieces []piece, marks int) (string, bool) {
	if len(pieces) < 2 {
		return "", false
	}
	written := false // a word that is code by itself, as in "main.rs"
	var joined strings.Builder
	for i, p := range pieces {
		joined.WriteString(p.text)
		written = written || !p.mark && codeMarkRE.MatchString(p.text)
		if i == 0 || p.mark {
			continue
		}
		switch before := pieces[i-1]; {
		case !before.mark:
			// Two words with no mark between them: only letters spelled out ("r s", "v 2").
			if len(before.text) != 1 || len(p.text) != 1 && !allDigits(p.text) {
				return "", false
			}
		case before.text == "." && dotNouns.has(p.text):
			return "", false
		}
	}
	first, last := pieces[0], pieces[len(pieces)-1]
	if !written {
		if first.text == "." && !pieces[1].mark && len(pieces[1].text) > 1 && !dotted.has(pieces[1].text) {
			return "", false
		}
		if marks == 1 && (last.mark || len(pieces) == 2 && markNouns.has(last.text)) {
			return "", false
		}
		if mark := pieces[1].text; marks == 1 && len(pieces) == 3 && pieces[1].mark && mark != "_" && mark != "::" {
			switch {
			case markNouns.has(last.text),
				mark == "/" && slashAdjectives.has(first.text),
				mark == "." && setOf("a an the these those").has(first.text):
				return "", false
			}
		}
	}
	return joined.String(), codeMarkRE.MatchString(joined.String())
}

func mayBeCamel(n []string) bool {
	if len(n) < 2 || len(n) > 6 {
		return false
	}
	for i, w := range n {
		if !identifierRE.MatchString(w) || w == "case" && caseStyles.has(wordAt(n, i-1)) {
			return false
		}
	}
	return true
}

// isCamel reports words that are an identifier though nobody said so: one of them is written
// as code already, or they have the shape of a hook, an accessor, a query or a handler.
func isCamel(raw, n []string) bool {
	if !mayBeCamel(n) {
		return false
	}
	seen := set{}
	for _, w := range n {
		if notInCamel.has(w) || seen.has(w) {
			return false
		}
		seen[w] = struct{}{}
	}
	for _, w := range raw {
		if hasInnerUpper(core(w)) {
			return true
		}
	}
	switch head := n[0]; {
	case head == "use":
		for _, w := range n[1:] {
			if hooks.has(w) {
				return true
			}
		}
		return n[1] == "layout" && wordAt(n, 2) == "effect" ||
			(n[1] == "local" || n[1] == "session") && wordAt(n, 2) == "storage"
	case len(n) == 2 && (head == "get" || head == "set"):
		return accessed.has(n[1])
	case len(n) >= 4 && finders.has(head):
		for _, w := range n[2 : len(n)-1] {
			if w == "by" {
				return true
			}
		}
	case head == "on" || head == "handle":
		return len(n) == 2 && events.has(n[1]) || len(n) == 3 && devices.has(n[1]) && motions.has(n[2])
	}
	return false
}

// camelCase joins the words, each but the first with a capital. One that has capitals of its
// own keeps them.
func camelCase(raw, n []string) string {
	var out strings.Builder
	for i, w := range n {
		if c := core(raw[i]); hasInnerUpper(c) {
			w = c
		}
		r, size := utf8.DecodeRuneInString(w)
		if i == 0 {
			r = unicode.ToLower(r)
		} else {
			r = unicode.ToUpper(r)
		}
		out.WriteRune(r)
		out.WriteString(w[size:])
	}
	return out.String()
}
