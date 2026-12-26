package hostkit

import (
	"fmt"
	"path"
	"regexp"
	"strings"
)

// The files a surface that provides ViewFile is for, as its manifest's files lists them: globs on
// a file's name. `*` is any run of characters, `?` is one character, and the rest stands for
// itself, in any case. A file that none of them matches is drawn as if no plugin were chosen.
const (
	// MaxFileGlobs is the most globs a surface lists.
	MaxFileGlobs = 32
	// MaxFileGlobLen is the longest glob, in characters.
	MaxFileGlobLen = 64
	// MaxFileGlobStars is the most `*` in one glob. The window runs the pattern in JavaScript,
	// which backtracks: a glob with k of them can take n^k steps on a name of n characters that
	// it does not match, and a name may have 255. With 2, the most globs against the worst name
	// take a millisecond in WebKit; with 3 they took 75.
	MaxFileGlobStars = 2
)

// FileGlobProblem is what is wrong with glob, or "" when nothing is.
func FileGlobProblem(glob string) string {
	if glob == "" || len(glob) > MaxFileGlobLen {
		return fmt.Sprintf("1 to %d ASCII characters", MaxFileGlobLen)
	}
	for _, r := range glob {
		if r < ' ' || r > '~' {
			return fmt.Sprintf("%q: 1 to %d ASCII characters, without control characters", glob, MaxFileGlobLen)
		}
	}
	switch {
	case strings.Trim(glob, "*") == "":
		return fmt.Sprintf("%q is every file: leave files out", glob)
	case strings.Contains(glob, "/"):
		return fmt.Sprintf("%q is a path: a glob matches a file's name, such as *.md", glob)
	case strings.ContainsAny(glob, `[]{}\`):
		c := glob[strings.IndexAny(glob, `[]{}\`)]
		return fmt.Sprintf("%q uses %c, which globs do not have: write one glob for each, such as *.csv and *.tsv", glob, c)
	case strings.Contains(glob, "**"):
		return fmt.Sprintf("%q has ** in it: one * is already any run of characters", glob)
	case strings.Count(glob, "*") > MaxFileGlobStars:
		return fmt.Sprintf("%q has %d *: %d at most, so that matching a name stays quick", glob, strings.Count(glob, "*"), MaxFileGlobStars)
	}
	return ""
}

// FileGlobsPattern is the source of a regular expression that matches a file's name when one of
// globs does, which are valid (FileGlobProblem). It holds no flags, because JavaScript's take none
// in the source. Go runs it with (?is), the window with "isu" (src/api/plugin.ts), and the two
// then agree on every name (testdata/file_globs.json):
//
//   - i with u, and Go's (?i), fold case by Unicode's simple folding, so *.ks matches a name
//     that ends in the Kelvin sign and a long s. Without u JavaScript folds only within ASCII.
//   - s, as Go's (?s), lets * and ? match a newline, which a name may have.
//   - u makes ? one code point, as Go's . is one rune: an emoji such as 😀 is one character,
//     and a flag, two code points, is two.
//
// Names are not normalized: an é written as e and an accent is two characters, as it is on disk.
// A leading dot is a character like any other, so *.md matches .notes.md. No globs, which is
// every file, have no pattern: "".
func FileGlobsPattern(globs []string) string {
	if len(globs) == 0 {
		return ""
	}
	alts := make([]string, len(globs))
	for i, g := range globs {
		var b strings.Builder
		for _, r := range g {
			switch r {
			case '*':
				b.WriteString(".*")
			case '?':
				b.WriteString(".")
			default:
				// QuoteMeta escapes only what is syntax in both Go and JavaScript with u, which
				// refuses an escape that is not.
				b.WriteString(regexp.QuoteMeta(string(r)))
			}
		}
		alts[i] = b.String()
	}
	return "^(?:" + strings.Join(alts, "|") + ")$"
}

// MatchFileGlobs reports whether the name of the file at p (the last element of a slash path)
// matches one of globs. No globs match every file.
func MatchFileGlobs(globs []string, p string) bool {
	if len(globs) == 0 {
		return true
	}
	re, err := regexp.Compile("(?is)" + FileGlobsPattern(globs))
	if err != nil {
		return false // a glob the manifest validation did not pass: it matches nothing
	}
	return re.MatchString(path.Base(p))
}
