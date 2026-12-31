package skills_test

import (
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"testing"
)

// TestNoOldPageCalls finds what a page wrote before every call gave one result and before
// some calls went, in all the pages and texts of this repository. Neither the types nor a
// page that runs shows the first: `if (await act(key))` is valid, and always true.
func TestNoOldPageCalls(t *testing.T) {
	read := 0
	for _, root := range []string{
		"files", "../../plugins", "../../docs/ARCHITECTURE.md", "../../docs/CONTRACT.md", "../../docs/THEMES.md", "../../.claude/skills", "../../gui/frontend/e2e",
		"../../gui/frontend/mock", "../../gui/frontend/src/components/plugin", "../../gui/frontend/src/pagelib",
	} {
		err := filepath.WalkDir(root, func(p string, d fs.DirEntry, err error) error {
			if err != nil {
				return err
			}
			if d.IsDir() {
				if slices.Contains([]string{"node_modules", "dist", "gen"}, d.Name()) {
					return fs.SkipDir
				}
				return nil
			}
			// What tells of the old calls, and the tests that a page with them is told.
			if !slices.Contains([]string{".md", ".html", ".js", ".jsx", ".ts", ".tsx"}, filepath.Ext(p)) ||
				slices.Contains([]string{"earlier-pages.md", "pageChecks.ts", "pageChecks.test.ts"}, filepath.Base(p)) {
				return nil
			}
			b, err := os.ReadFile(p)
			if err != nil {
				return err
			}
			read++
			problems := alwaysTrue(string(b))
			// The app's own code has names of its own that a page can no longer use.
			if !strings.Contains(p, "gui/frontend/src") && !strings.Contains(p, "gui/frontend/mock") {
				problems = append(problems, goneCalls(string(b))...)
			}
			for _, problem := range problems {
				t.Errorf("%s:%s", p, problem)
			}
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
	}
	if read < 100 {
		t.Errorf("read %d files; the roots have moved", read)
	}
}

var (
	// A call whose result is an object now, and was a boolean, or nothing, before.
	resultCall = regexp.MustCompile(`\bawait\s+(?:[\w$]+(?:\?|!)?\.)*(?:act|remember|rememberDraft|rememberShared)\(`)
	// What comes before the call when its result is taken for a yes or no.
	truthBefore = regexp.MustCompile(`(?:\b(?:if|while)\s*\(|!|&&|\|\||\bBoolean\()\s*\(*\s*$`)
	truthAfter  = regexp.MustCompile(`^\s*(?:\?[^.?]|&&|\|\|)`)
	namedBefore = regexp.MustCompile(`\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*$`)
	goneCall    = regexp.MustCompile(`\bcredentials\??\.connect\(|\bdialogs\??\.(?:register|open)\(|\b(?:cfView|view)\.open\(|[^{\w]cf\.version\b|\b(?:useThreads?|parsePatch|readPullRequestDiff|readPullRequestFile|phraseAtCaret)\(|["'` + "`" + `]open-(?:thread|terminal)["'` + "`" + `]`)
)

// alwaysTrue finds the results that a page's code takes for a yes or no, each with its line.
func alwaysTrue(text string) []string {
	var out []string
	for _, m := range resultCall.FindAllStringIndex(text, -1) {
		call, before, after := text[m[0]:m[1]]+"…)", text[:m[0]], afterCall(text[m[1]:])
		if name := namedBefore.FindStringSubmatch(before); name != nil {
			// The result under a name, taken for a yes or no in what follows soon.
			n := regexp.QuoteMeta(name[1])
			if regexp.MustCompile(`\bif\s*\(!?` + n + `\s*(?:\)|&&|\|\|)|!` + n + `\b[^.?]|\b` + n + `\s*\?[^.?]`).MatchString(after[:min(400, len(after))]) {
				out = append(out, fmt.Sprintf("%d: %s is always true as %s: look at its ok", lineAt(text, m[0]), call, name[1]))
			}
			continue
		}
		// `(await act(key)).ok` is right in any place.
		if rest, ok := strings.CutPrefix(after, ")"); ok && strings.HasPrefix(rest, ".") {
			continue
		}
		if truthBefore.MatchString(before) || truthAfter.MatchString(after) {
			out = append(out, fmt.Sprintf("%d: %s is always true: look at its ok", lineAt(text, m[0]), call))
		}
	}
	return out
}

// goneCalls finds what a page can no longer call, each with its line.
func goneCalls(text string) []string {
	var out []string
	for _, m := range goneCall.FindAllStringIndex(text, -1) {
		out = append(out, fmt.Sprintf("%d: %s is gone (earlier-pages.md)", lineAt(text, m[0]), strings.Trim(text[m[0]:m[1]], "( \"'`")))
	}
	return out
}

func lineAt(text string, at int) int { return 1 + strings.Count(text[:at], "\n") }

// afterCall is what follows the ")" of a call whose text starts after its "(".
func afterCall(text string) string {
	depth := 0
	for i, r := range text {
		switch r {
		case '(':
			depth++
		case ')':
			if depth == 0 {
				return text[i+1:]
			}
			depth--
		}
	}
	return ""
}

func TestOldPageCallsChecker(t *testing.T) {
	always := func(call string) []string { return []string{"1: " + call + " is always true: look at its ok"} }
	for _, tt := range []struct {
		text string
		want []string
	}{
		{`if (await cfView.act("retry")) done()`, always("await cfView.act(…)")},
		{`if (!await view.act(key(1))) fail()`, always("await view.act(…)")},
		{`if (!(await act("retry"))) fail()`, always("await act(…)")},
		{`const ok = busy && await act("retry")`, always("await act(…)")},
		{`await cfView.rememberShared({ wrap }) ? saved() : full()`, always("await cfView.rememberShared(…)")},
		{"const ok = await act('retry')\nif (!ok) fail()", []string{"1: await act(…) is always true as ok: look at its ok"}},
		{`const { ok, error } = await act("retry"); if (!ok) fail(error)`, nil},
		{`const r = await act("retry"); if (!r.ok) fail(r.error)`, nil},
		{`if (!(await act("retry")).ok) fail()`, nil},
		{`await cfView.remember({ sort }); if (sort) draw()`, nil},
		{`dialogs.register("x", spec); credentials?.connect(key, origin)`, []string{"1: dialogs.register is gone (earlier-pages.md)", "1: credentials?.connect is gone (earlier-pages.md)"}},
		{`dialogs.open(spec)`, []string{"1: dialogs.open is gone (earlier-pages.md)"}},
		{`cfView.open("thread"); actions.includes("open-terminal")`, []string{"1: cfView.open is gone (earlier-pages.md)", "1: open-terminal is gone (earlier-pages.md)"}},
		{`window.open(url)`, nil},
	} {
		if got := append(alwaysTrue(tt.text), goneCalls(tt.text)...); !slices.Equal(got, tt.want) {
			t.Errorf("%s: got %q, want %q", tt.text, got, tt.want)
		}
	}
}
