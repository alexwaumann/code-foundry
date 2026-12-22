package theme

import (
	"os"
	"regexp"
	"slices"
	"strings"
	"testing"
)

var docToken = regexp.MustCompile("`(--[a-z0-9-]+)`")

// TestPageTokensAreServed: every promised name is in the stylesheet, once.
func TestPageTokensAreServed(t *testing.T) {
	seen := map[string]bool{}
	for _, g := range PageTokens {
		for _, name := range g.Tokens {
			if seen[name] {
				t.Errorf("%s is listed twice", name)
			}
			seen[name] = true
			if !IsSlot(name) && !strings.Contains(FrameBaseCSS(), "\n  "+name+":") {
				t.Errorf("%s is promised and not served", name)
			}
		}
	}
}

// TestPageTokensAreDocumented: THEMES.md has the same groups with the same names in the same
// order, and the type roles that theme.css has.
func TestPageTokensAreDocumented(t *testing.T) {
	b, err := os.ReadFile("../../docs/THEMES.md")
	if err != nil {
		t.Fatal(err)
	}
	_, section, ok := strings.Cut(string(b), "\n## Names a page can rely on\n")
	if !ok {
		t.Fatal("no such section")
	}
	section, _, _ = strings.Cut(section, "\n## ")
	for _, g := range PageTokens {
		_, line, ok := strings.Cut(section, "\n- **"+g.Name+"**: ")
		if !ok {
			t.Errorf("no line for %s", g.Name)
			continue
		}
		line, _, _ = strings.Cut(line, "\n- ")
		line, _, _ = strings.Cut(line, "\n\n")
		var got []string
		for _, m := range docToken.FindAllStringSubmatch(line, -1) {
			got = append(got, m[1])
		}
		if !slices.Equal(got, g.Tokens) {
			t.Errorf("%s: documented %q, promised %q", g.Name, got, g.Tokens)
		}
	}
	if n := strings.Count(section, "\n- **"); n != len(PageTokens)+1 {
		t.Errorf("%d groups are documented, want the %d and the type roles", n, len(PageTokens))
	}
	_, roles, _ := strings.Cut(section, "\n- **Type roles**")
	for _, m := range regexp.MustCompile(`(?m)^  \.(text-[a-z-]+) \{`).FindAllStringSubmatch(FrameBaseCSS(), -1) {
		if !strings.Contains(roles, "`"+m[1]+"`") {
			t.Errorf("the type role %s is not documented", m[1])
		}
	}
}
