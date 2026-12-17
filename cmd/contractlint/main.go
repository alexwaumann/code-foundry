// Command contractlint holds the public contract to its rules (docs/ARCHITECTURE.md §15): the
// names and values of what pluginsdk/pageapi, internal/command and pluginsdk declare. `make
// go-lint` runs it, from the repository's root. It prints a line for each declaration that
// breaks a rule, with what to write instead, and then exits with 1.
//
// What broke a rule before there was one is listed in known/, a file for each area, and is
// not printed (-known prints it too). The lists only get shorter: a line whose declaration is
// right by now is an error of its own, and -prune takes those out. Nothing adds a line.
package main

import (
	"cmp"
	"errors"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
)

func main() {
	dir := flag.String("dir", "cmd/contractlint/known", "the directory of the known problems")
	prune := flag.Bool("prune", false, "take out of the lists what is fixed")
	all := flag.Bool("known", false, "print the known problems too")
	flag.Parse()
	lines, err := run(*dir, *prune, *all)
	for _, line := range lines {
		fmt.Println(line)
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "contractlint:", err)
	}
	if err != nil || len(lines) > 0 {
		os.Exit(1)
	}
}

func run(dir string, prune, all bool) ([]string, error) {
	c, err := load(".")
	if err != nil {
		return nil, err
	}
	found := check(c)
	known, err := readKnown(dir)
	if err != nil {
		return nil, err
	}
	fresh, fixed := compare(found, known)
	if prune {
		if err := removeKnown(dir, known, fixed); err != nil {
			return nil, err
		}
		fixed = nil
	}
	if all {
		fresh = found
	}
	var lines []string
	for _, p := range fresh {
		lines = append(lines, p.String())
	}
	for _, k := range fixed {
		lines = append(lines, fmt.Sprintf("%s: %q is fixed; take its line out, or run go run ./cmd/contractlint -prune", filepath.Join(dir, k.file), k.entry))
	}
	return lines, nil
}

// problem is a declaration that breaks a rule.
type problem struct {
	decl
	rule string
	// part is what of the declaration is wrong, such as a value or a field.
	part, text string
}

func (p problem) String() string { return fmt.Sprintf("%s: %s (%s)", p.pos, p.text, p.rule) }

// known is the problem in a list: no line number, which any edit would change.
func (p problem) known() known {
	return known{p.area + ".txt", strings.TrimSpace(p.name+" "+p.part) + " (" + p.rule + ")"}
}

// known is a line of a list in known/.
type known struct{ file, entry string }

func check(c contract) []problem {
	var out []problem
	for _, r := range rules {
		r.check(c, func(d decl, part, format string, args ...any) {
			if r.area != "" {
				d.area = r.area
			}
			out = append(out, problem{decl: d, rule: r.name, part: part, text: fmt.Sprintf(format, args...)})
		})
	}
	slices.SortFunc(out, func(a, b problem) int {
		return cmp.Or(cmp.Compare(a.pos.file, b.pos.file), cmp.Compare(a.pos.line, b.pos.line), cmp.Compare(a.text, b.text))
	})
	return out
}

// compare gives what is found and not known, and what is known and no longer found.
func compare(found []problem, list []known) (fresh []problem, fixed []known) {
	have := map[known]bool{}
	for _, k := range list {
		have[k] = true
	}
	still := map[known]bool{}
	for _, p := range found {
		still[p.known()] = true
		if !have[p.known()] {
			fresh = append(fresh, p)
		}
	}
	for _, k := range list {
		if !still[k] {
			fixed = append(fixed, k)
		}
	}
	return fresh, fixed
}

func readKnown(dir string) ([]known, error) {
	files, err := filepath.Glob(filepath.Join(dir, "*.txt"))
	if err != nil {
		return nil, err
	}
	var out []known
	for _, file := range files {
		text, err := os.ReadFile(file)
		if err != nil {
			return nil, err
		}
		for entry := range strings.Lines(string(text)) {
			out = append(out, known{filepath.Base(file), strings.TrimSpace(entry)})
		}
	}
	return out, nil
}

// removeKnown writes the lists without what is fixed, and no file for an empty one.
func removeKnown(dir string, list, fixed []known) error {
	left := map[string]string{}
	for _, k := range list {
		if !slices.Contains(fixed, k) {
			left[k.file] += k.entry + "\n"
		}
	}
	var errs []error
	for _, k := range fixed {
		if text, ok := left[k.file]; ok {
			errs = append(errs, os.WriteFile(filepath.Join(dir, k.file), []byte(text), 0o644))
		} else if err := os.Remove(filepath.Join(dir, k.file)); !errors.Is(err, os.ErrNotExist) {
			errs = append(errs, err)
		}
	}
	return errors.Join(errs...)
}
