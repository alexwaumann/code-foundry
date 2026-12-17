// Command contractlint holds the public contract to its rules (docs/ARCHITECTURE.md §15): the
// names and values of what pluginsdk/pageapi, internal/command and pluginsdk declare. `make
// go-lint` runs it, from the repository's root. It prints a line for each declaration that
// breaks a rule, with what to write instead, and then exits with 1. There are no exceptions:
// a rule that is wrong for a name is changed in rules.go or words.go, with the reason beside it.
package main

import (
	"cmp"
	"fmt"
	"os"
	"slices"
)

func main() {
	c, err := load(".")
	if err != nil {
		fmt.Fprintln(os.Stderr, "contractlint:", err)
		os.Exit(1)
	}
	found := check(c)
	for _, p := range found {
		fmt.Println(p)
	}
	if len(found) > 0 {
		os.Exit(1)
	}
}

// problem is a declaration that breaks a rule.
type problem struct {
	decl
	rule, text string
}

func (p problem) String() string { return fmt.Sprintf("%s: %s (%s)", p.pos, p.text, p.rule) }

func check(c contract) []problem {
	var out []problem
	for _, r := range rules {
		r.check(c, func(d decl, format string, args ...any) {
			out = append(out, problem{decl: d, rule: r.name, text: fmt.Sprintf(format, args...)})
		})
	}
	slices.SortFunc(out, func(a, b problem) int {
		return cmp.Or(cmp.Compare(a.pos.file, b.pos.file), cmp.Compare(a.pos.line, b.pos.line), cmp.Compare(a.text, b.text))
	})
	return out
}
