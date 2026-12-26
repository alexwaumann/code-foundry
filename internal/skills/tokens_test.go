package skills_test

import (
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/theme"
)

var (
	// slotName is a slot by its name, slotClass by its utility (hover:bg-cf-surface-raised/50).
	slotName  = regexp.MustCompile(`--(?:cf|terminal|syn|sh)-[a-z0-9]+(?:-[a-z0-9]+)*`)
	slotClass = regexp.MustCompile(`\b(?:bg|text|border|border-[trblxy]|ring|fill|stroke|outline|decoration|divide|caret|accent|shadow|from|via|to|placeholder)-(cf-[a-z0-9]+(?:-[a-z0-9]+)*)`)
	varName   = regexp.MustCompile(`var\(\s*(--[a-z0-9-]+)`)
	// builtName is a slot's name put together in a template (`--terminal-ansi-${n}`), which the scan cannot read.
	builtName = regexp.MustCompile(`--(?:cf|terminal|syn|sh)-[a-z0-9-]*\$\{`)
	alias     = regexp.MustCompile(`(?m)^  (--[a-z0-9-]+):`)
)

// TestPagesUseOnlyPromisedTokens: what the bundled plugins, the examples and the skills paint
// with is on the list that a page can rely on (theme.PageTokens). A name that one of them needs
// goes on the list; a page elsewhere has no better way to know it than they do.
func TestPagesUseOnlyPromisedTokens(t *testing.T) {
	aliases := map[string]bool{}
	for _, m := range alias.FindAllStringSubmatch(theme.FrameBaseCSS(), -1) {
		aliases[m[1]] = true
	}
	used := map[string]bool{}
	for _, root := range []string{"files", "../store/ember/files", "../../plugins/bundled", "../../plugins/examples"} {
		err := filepath.WalkDir(root, func(p string, d fs.DirEntry, err error) error {
			if err != nil {
				return err
			}
			if d.IsDir() {
				if d.Name() == "node_modules" {
					return fs.SkipDir
				}
				return nil
			}
			if !slices.Contains([]string{".md", ".html", ".css", ".ts", ".tsx", ".js", ".jsx"}, filepath.Ext(p)) {
				return nil
			}
			b, err := os.ReadFile(p)
			if err != nil {
				return err
			}
			if slices.Contains([]string{".ts", ".tsx", ".js", ".jsx"}, filepath.Ext(p)) {
				if built := builtName.FindString(string(b)); built != "" {
					t.Errorf("%s builds a name (%s…}): write the names out, so that this test sees them", p, built)
				}
			}
			for _, name := range tokensIn(string(b), aliases) {
				used[name] = true
				if !theme.IsPageToken(name) {
					t.Errorf("%s uses %s, which is internal: use a promised one, or add it to theme.PageTokens and docs/THEMES.md", p, name)
				}
			}
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
	}
	// The scan itself: these three are the only way it reads a name.
	for _, name := range []string{"--cf-quote-border", "--cf-text-muted", "--font-mono"} {
		if !used[name] {
			t.Errorf("%s was not found, although a bundled plugin uses it", name)
		}
	}
}

// tokensIn are the names of the frame stylesheet that text uses. An alias of a component name
// (--accent) counts only where the text does not declare one of that name itself, as a mockup does.
func tokensIn(text string, aliases map[string]bool) []string {
	var out []string
	add := func(name string) {
		if !slices.Contains(out, name) {
			out = append(out, name)
		}
	}
	for _, at := range slotName.FindAllStringIndex(text, -1) {
		// A family with its end left open (`--cf-diff-…`, `--cf-<name>`) names none.
		if rest := text[at[1]:]; !strings.HasPrefix(rest, "-") && !strings.HasPrefix(rest, "…") {
			add(text[at[0]:at[1]])
		}
	}
	for _, m := range slotClass.FindAllStringSubmatchIndex(text, -1) {
		if rest := text[m[1]:]; !strings.HasPrefix(rest, "-") && !strings.HasPrefix(rest, "…") {
			add("--" + text[m[2]:m[3]])
		}
	}
	for _, m := range varName.FindAllStringSubmatch(text, -1) {
		if aliases[m[1]] && !strings.Contains(text, m[1]+":") {
			add(m[1])
		}
	}
	return out
}

func TestTokensIn(t *testing.T) {
	got := tokensIn("a { color: var(--cf-text) } `--cf-<name>` `--cf-diff-…` <p class=\"hover:bg-cf-chrome/50 bg-cf-*\"> var(--card) --accent: red; var(--accent)", map[string]bool{"--card": true, "--accent": true})
	if want := []string{"--cf-text", "--cf-chrome", "--card"}; !slices.Equal(got, want) {
		t.Errorf("got %q, want %q", got, want)
	}
}
