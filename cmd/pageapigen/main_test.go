package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestWrite(t *testing.T) {
	dir := t.TempDir()
	out := func(name string) string {
		raw, err := os.ReadFile(filepath.Join(dir, name))
		if err != nil {
			t.Fatal(err)
		}
		return string(raw)
	}
	for _, name := range []string{typesFile, tableFile} {
		if err := os.MkdirAll(filepath.Dir(filepath.Join(dir, name)), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	source := filepath.Join("..", "..", "pluginsdk", "pageapi")
	if err := write(dir, source); err != nil {
		t.Fatal(err)
	}
	types, table := out(typesFile), out(tableFile)

	// A type's comment comes along, in one line and in several.
	for _, want := range []string{
		"/** LinkedPullRequest is a pull request of a thread. */\nexport interface LinkedPullRequest {",
		"/**\n * ThreadSummary is a thread: where it works",
		"/** ThreadStatus is what a thread is doing. */\nexport type ThreadStatus = ",
	} {
		if !strings.Contains(types, want) {
			t.Errorf("the types do not have %q", want)
		}
	}

	// The old name of an argument is for pages that have it already.
	if strings.Contains(types+table, "repo-slug") {
		t.Error("the types or the table have an argument's old name")
	}

	if err := write(dir, t.TempDir()); err == nil {
		t.Error("wrote types without their comments")
	}
}

func TestComment(t *testing.T) {
	for doc, want := range map[string]string{
		"":                   "",
		"One line.":          "/** One line. */\n",
		"Two\nlines.":        "/**\n * Two\n * lines.\n */\n",
		"One.\n\nAnother.":   "/**\n * One.\n *\n * Another.\n */\n",
		"A list:\n\n  - one": "/**\n * A list:\n *\n *   - one\n */\n",
	} {
		if got := comment(doc); got != want {
			t.Errorf("%q: %q, want %q", doc, got, want)
		}
	}
}
