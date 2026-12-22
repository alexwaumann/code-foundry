package pagelib

import (
	"regexp"
	"slices"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/docs"
)

// The classes that docs/THEMES.md promises to a page are in /cf/v1/ui.css. One that fails here
// belongs back in pageSafelist (gui/frontend/src/pagelib/theme.ts), not out of the document.
func TestPromisedClasses(t *testing.T) {
	_, names, ok := strings.Cut(string(docs.Themes), "\n## Names a page can rely on\n")
	if !ok {
		t.Fatal("docs/THEMES.md has no names that a page can rely on")
	}
	variables, rest, ok := strings.Cut(names, "\nEverything else in the stylesheet is internal")
	if !ok {
		t.Fatal("docs/THEMES.md no longer says where the promised variables end")
	}
	var colours []string
	for _, m := range regexp.MustCompile("`--(cf-[a-z0-9-]+)`").FindAllStringSubmatch(variables, -1) {
		colours = append(colours, m[1])
	}
	_, block, ok := strings.Cut(rest, "\n```classes\n")
	block, _, closed := strings.Cut(block, "\n```")
	if !ok || !closed {
		t.Fatal("docs/THEMES.md has no list of classes")
	}
	block = strings.ReplaceAll(block, "<colour>", "{"+strings.Join(colours, ",")+"}")
	n := 0
	for _, pattern := range strings.Fields(block) {
		for _, class := range expand(pattern) {
			n++
			if !UIClass(class) {
				t.Errorf("/cf/v1/ui.css has no %s", class)
			}
		}
	}
	if len(colours) < 40 || n < 1000 {
		t.Errorf("found %d colours and %d classes: the document is no longer read right", len(colours), n)
	}
}

// expand is each class that a pattern with choices in braces stands for.
func expand(pattern string) []string {
	before, rest, ok := strings.Cut(pattern, "{")
	if !ok {
		return []string{pattern}
	}
	choices, after, _ := strings.Cut(rest, "}")
	var out []string
	for choice := range strings.SplitSeq(choices, ",") {
		for _, end := range expand(after) {
			out = append(out, before+choice+end)
		}
	}
	return out
}

func TestExpand(t *testing.T) {
	if got, want := expand("{,hover:}p-{1,2.5}"), []string{"p-1", "p-2.5", "hover:p-1", "hover:p-2.5"}; !slices.Equal(got, want) {
		t.Errorf("expand = %q, want %q", got, want)
	}
}
