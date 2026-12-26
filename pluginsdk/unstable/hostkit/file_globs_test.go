package hostkit

import (
	"encoding/json"
	"fmt"
	"os"
	"strings"
	"testing"
)

// fileGlobTable is testdata/file_globs.json, which the window's test reads too.
type fileGlobTable struct {
	Patterns []struct {
		Why         string   `json:"why"`
		Globs       []string `json:"globs"`
		Pattern     string   `json:"pattern"`
		Match, Miss []string
	} `json:"patterns"`
	Refused []struct {
		Glob    string `json:"glob"`
		Problem string `json:"problem"`
	} `json:"refused"`
}

func readFileGlobTable(t *testing.T) fileGlobTable {
	t.Helper()
	data, err := os.ReadFile("testdata/file_globs.json")
	if err != nil {
		t.Fatal(err)
	}
	var table fileGlobTable
	if err := json.Unmarshal(data, &table); err != nil {
		t.Fatal(err)
	}
	return table
}

func TestFileGlobsPattern(t *testing.T) {
	for _, c := range readFileGlobTable(t).Patterns {
		t.Run(c.Why, func(t *testing.T) {
			for _, g := range c.Globs {
				if p := FileGlobProblem(g); p != "" {
					t.Fatalf("FileGlobProblem(%q) = %q", g, p)
				}
			}
			if got := FileGlobsPattern(c.Globs); got != c.Pattern {
				t.Errorf("FileGlobsPattern(%q) = %q, want %q", c.Globs, got, c.Pattern)
			}
			for _, name := range c.Match {
				if !MatchFileGlobs(c.Globs, "/repo/dir/"+name) {
					t.Errorf("%q does not match %q", c.Globs, name)
				}
			}
			for _, name := range c.Miss {
				if MatchFileGlobs(c.Globs, "/repo/dir/"+name) {
					t.Errorf("%q matches %q", c.Globs, name)
				}
			}
		})
	}
}

func TestFileGlobProblem(t *testing.T) {
	for _, c := range readFileGlobTable(t).Refused {
		if got := FileGlobProblem(c.Glob); got != c.Problem {
			t.Errorf("FileGlobProblem(%q) = %q, want %q", c.Glob, got, c.Problem)
		}
	}
}

func TestMatchFileGlobs(t *testing.T) {
	if !MatchFileGlobs(nil, "/a/b.go") {
		t.Error("no globs is every file")
	}
	// The name is the last element: a folder that matches does not.
	if MatchFileGlobs([]string{"*.csv"}, "/data.csv/notes.md") || !MatchFileGlobs([]string{"*.csv"}, "/notes.md/data.csv") {
		t.Error("matched the folder, not the name")
	}
}

// What bounds the window's cost: a RegExp backtracks, and a glob with k * can take n^k steps on a
// name of n characters that it does not match. Each alternative of the worst manifest has no more
// than MaxFileGlobStars of them, and one more is refused. (In WebKit 32 globs of 2 take about a
// millisecond on 255 characters, of 3 about 75.)
func TestFileGlobsPatternBound(t *testing.T) {
	globs := make([]string, MaxFileGlobs)
	for i := range globs {
		globs[i] = strings.Repeat("*a", MaxFileGlobStars) + fmt.Sprintf("b%d", i)
		if p := FileGlobProblem(globs[i]); p != "" {
			t.Fatal(p)
		}
	}
	if p := FileGlobProblem("*x" + globs[0]); !strings.Contains(p, "at most") {
		t.Errorf("one * more: %q", p)
	}
	pattern := FileGlobsPattern(globs)
	alts := strings.Split(strings.TrimSuffix(strings.TrimPrefix(pattern, "^(?:"), ")$"), "|")
	if len(alts) != MaxFileGlobs {
		t.Fatalf("%d alternatives in %s", len(alts), pattern)
	}
	for _, a := range alts {
		if n := strings.Count(a, ".*"); n != MaxFileGlobStars || strings.Count(a, "*") != n {
			t.Errorf("%q has %d .*", a, n)
		}
	}
	if MatchFileGlobs(globs, strings.Repeat("a", 255)) {
		t.Error("matched the worst name")
	}
}
