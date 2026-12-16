package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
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
	for _, name := range []string{typesFile, tableFile, mockFile} {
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
		"/**\n * ThreadSummary is everything the app knows about a thread",
		"/** ThreadStatus is what a thread is doing. */\nexport type ThreadStatus = ",
	} {
		if !strings.Contains(types, want) {
			t.Errorf("the types do not have %q", want)
		}
	}

	// The old name of an argument is the mock's to know, and nobody else's.
	if strings.Contains(types+table, "repo-slug") {
		t.Error("the types or the table have an argument's old name")
	}
	if want := "    \"detail.checks\": [\"detail.commit.checkRuns\"],\n"; !strings.Contains(table, want) {
		t.Errorf("the table does not say where the checks of pr.detail went: no %q", want)
	}
	var mock mockFileContent
	if err := json.Unmarshal([]byte(out(mockFile)), &mock); err != nil {
		t.Fatal(err)
	}
	if got := mock.Operations["pr.checks"].Was["repo-slug"]; got != "repo" {
		t.Errorf("the mock takes pr.checks's repo-slug for %q", got)
	}

	// The mock knows the whole of each read's result.
	known := func(typ string) bool {
		typ = strings.TrimSuffix(typ, "[]")
		_, ok := mock.Types[typ]
		return ok || typ == "string" || typ == "number" || typ == "boolean" || typ == "time"
	}
	for _, op := range pageapi.Operations() {
		if op.Kind == pageapi.Read && !known(mock.Operations[op.Name].Result) {
			t.Errorf("%s's result is a %q", op.Name, mock.Operations[op.Name].Result)
		}
	}
	for name, typ := range mock.Types {
		if (len(typ.Fields) == 0) == (len(typ.Values) == 0) {
			t.Errorf("%s is neither an object nor an enum: %+v", name, typ)
		}
		for _, f := range typ.Fields {
			if !known(f.Type) {
				t.Errorf("%s.%s is a %q", name, f.Name, f.Type)
			}
		}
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
