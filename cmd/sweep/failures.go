package main

import (
	"bufio"
	"bytes"
	"fmt"
	"regexp"
	"strings"
	"unicode/utf8"
)

const maxLines = 40

var (
	ansi = regexp.MustCompile("\x1b\\[[0-9;]*m")
	// The lines of a check's log that say what failed: Go's test failures, panics and
	// races, vitest's failed files and tests, the type checker's and the linters' errors,
	// gofmt, and make's own line for the target that failed.
	failLine  = regexp.MustCompile(`^(--- FAIL: |    --- FAIL: |FAIL\s|panic: |WARNING: DATA RACE| FAIL  |gofmt needed|.*error TS[0-9]+:|.*\([A-Z]+[0-9]+\)$|make(\[[0-9]+\])?: \*\*\* |sweep: .*the check was stopped)`)
	goTest    = regexp.MustCompile(`^--- FAIL: (\S+)`)
	goPkg     = regexp.MustCompile(`^FAIL\s+(\S+)\s`)
	vitest    = regexp.MustCompile(`^ FAIL  (.+?)\s*$`)
	makeStep  = regexp.MustCompile(`^make(?:\[[0-9]+\])?: \*\*\* \[([^\]]+)\]`)
	modPrefix = "github.com/alexwaumann/code-foundry/"
)

// failures reads a check's log: the lines that say what failed (at most maxLines, each
// once), and the names of what failed for a status's description. The names are the
// failed Go tests and vitest tests; failing those, the packages that did not build; failing
// those, the first lines that name a failure (a lint error, gofmt, a stopped sweep), and
// last of all the make target that failed.
func failures(log []byte) (names, lines []string) {
	seen := map[string]bool{}
	var tests, pkgs, steps, other []string
	add := func(list *[]string, v string) {
		if !seen["n:"+v] {
			seen["n:"+v] = true
			*list = append(*list, v)
		}
	}
	sc := bufio.NewScanner(bytes.NewReader(log))
	sc.Buffer(make([]byte, 1<<20), 1<<20)
	for sc.Scan() {
		line := ansi.ReplaceAllString(sc.Text(), "")
		if !failLine.MatchString(line) {
			continue
		}
		if !seen["l:"+line] && len(lines) < maxLines {
			seen["l:"+line] = true
			lines = append(lines, line)
		}
		switch {
		case goTest.MatchString(line):
			add(&tests, goTest.FindStringSubmatch(line)[1])
		case vitest.MatchString(line):
			add(&tests, vitest.FindStringSubmatch(line)[1])
		case goPkg.MatchString(line):
			add(&pkgs, strings.TrimPrefix(goPkg.FindStringSubmatch(line)[1], modPrefix))
		case makeStep.MatchString(line):
			add(&steps, "make "+makeStep.FindStringSubmatch(line)[1])
		case !strings.HasPrefix(line, "    --- FAIL: ") && !strings.HasPrefix(line, "make"):
			add(&other, strings.TrimSpace(line))
		}
	}
	switch {
	case len(tests) > 0:
		names = tests
	case len(pkgs) > 0:
		names = pkgs
	case len(other) > 0:
		names = other
	default:
		names = steps
	}
	return names, lines
}

// describe is a status's description, which GitHub cuts at 140 characters: the tree on
// green; on red what failed, as many names as fit and a count of the rest, then the tree.
func describe(green bool, tree string, names []string) string {
	if green {
		return "tree " + tree
	}
	tail := " · tree " + short(tree)
	budget := 140 - utf8.RuneCountInString(tail)
	desc := ""
	for i, n := range names {
		cand := n
		if desc != "" {
			cand = desc + ", " + n
		}
		suffix := ""
		if rest := len(names) - i - 1; rest > 0 {
			suffix = fmt.Sprintf(" +%d", rest)
		}
		if utf8.RuneCountInString(cand+suffix) <= budget {
			desc = cand
			continue
		}
		if desc == "" {
			return cut(n, budget-utf8.RuneCountInString(suffix)) + suffix + tail
		}
		return desc + fmt.Sprintf(" +%d", len(names)-i) + tail
	}
	if desc == "" {
		desc = "red"
	}
	return desc + tail
}

// cut shortens s to n characters, the last one an ellipsis.
func cut(s string, n int) string {
	r := []rune(s)
	if len(r) <= n {
		return s
	}
	return string(r[:n-1]) + "…"
}

func short(sha string) string {
	if len(sha) > 9 {
		return sha[:9]
	}
	return sha
}
