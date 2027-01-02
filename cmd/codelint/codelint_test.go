package main

import (
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

// lint writes the files into a tree of their own and gives what check says of them.
func lint(t *testing.T, files map[string]string) []string {
	t.Helper()
	root := t.TempDir()
	for name, text := range files {
		at := filepath.Join(root, filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(at), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(at, []byte(text), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	loaded, err := load(root)
	if err != nil {
		t.Fatal(err)
	}
	var out []string
	for _, p := range check(loaded) {
		out = append(out, p.String())
	}
	return out
}

func TestRules(t *testing.T) {
	const ours = `"github.com/alexwaumann/code-foundry/`
	for _, tc := range []struct {
		name, file, text string
		// want is where a problem is and with which rule, "" for none.
		want string
		// says is a part of its text.
		says string
	}{
		{"a store imports the API", "internal/store/gh/a.go", "package gh\n\nimport _ " + ours + `internal/api"`, "3 store-import", "a store imports internal/api; publish it in the store's snapshot"},
		{"a store imports a package of the GUI", "internal/store/skill/market/a.go", "package market\n\nimport _ " + ours + `gui/window"`, "3 store-import", "a store imports gui/window"},
		{"a store imports another store", "internal/store/gh/a.go", "package gh\n\nimport _ " + ours + `internal/store/project"`, "", ""},
		{"a store imports a package whose name begins alike", "internal/store/gh/a.go", "package gh\n\nimport _ " + ours + `internal/apikey"`, "", ""},
		{"the daemon imports the API", "internal/daemon/a.go", "package daemon\n\nimport _ " + ours + `internal/api"`, "", ""},
		{"a store's test imports the API", "internal/store/gh/a_test.go", "package gh_test\n\nimport _ " + ours + `internal/api"`, "", ""},

		{"fmt.Println", "internal/a/a.go", "package a\n\nimport \"fmt\"\n\nfunc f() { fmt.Println(1) }", "5 print", "log it with log/slog"},
		{"fmt.Printf under another name", "internal/a/a.go", "package a\n\nimport f \"fmt\"\n\nfunc g() { f.Printf(\"\") }", "5 print", ""},
		{"println", "internal/a/a.go", "package a\n\nfunc f() { println(1) }", "3 print", ""},
		{"fmt.Fprintln to stderr", "internal/a/a.go", "package a\n\nimport (\n\t\"fmt\"\n\t\"os\"\n)\n\nfunc f() { fmt.Fprintln(os.Stderr, 1) }", "8 print", ""},
		{"a write to stdout", "internal/a/a.go", "package a\n\nimport \"os\"\n\nfunc f() { _, _ = os.Stdout.WriteString(\"\") }", "5 print", ""},
		{"a write to stdout behind a build tag", "internal/a/a.go", "//go:build other\n\npackage a\n\nimport \"os\"\n\nfunc f() { _, _ = os.Stdout.Write(nil) }", "7 print", ""},
		{"the SDK writes to stdout", "pluginsdk/a.go", "package pluginsdk\n\nimport (\n\t\"fmt\"\n\t\"os\"\n)\n\nfunc f() { fmt.Fprintln(os.Stdout, 1) }", "8 print", ""},
		{"the SDK writes to stderr, the plugin's log", "pluginsdk/a.go", "package pluginsdk\n\nimport (\n\t\"fmt\"\n\t\"os\"\n)\n\nfunc f() { fmt.Fprintln(os.Stderr, 1) }", "", ""},
		{"a writer that the caller gives", "internal/a/a.go", "package a\n\nimport (\n\t\"fmt\"\n\t\"io\"\n)\n\nfunc f(w io.Writer) { fmt.Fprintln(w, 1) }", "", ""},
		{"stderr handed on", "internal/a/a.go", "package a\n\nimport \"os\"\n\nvar stderr = os.Stderr\n\nfunc f() { _, _ = os.Stderr.Stat() }", "", ""},
		{"functions called like fmt's", "internal/a/a.go", "package a\n\ntype out struct{}\n\nfunc (out) print() {}\n\nfunc Println() {}\n\nfunc f(o out) { o.print(); Println() }", "", ""},
		{"an executable prints", "cmd/a/a.go", "package main\n\nimport \"fmt\"\n\nfunc main() { fmt.Println(1) }", "", ""},

		{"log", "internal/a/a.go", "package a\n\nimport \"log\"\n\nfunc f() { log.Fatal(1) }", "3 log", "use log/slog"},
		{"log/slog", "internal/a/a.go", "package a\n\nimport \"log/slog\"\n\nfunc f() { slog.Info(\"\") }", "", ""},
		{"an executable logs", "plugins/examples/a/main.go", "package main\n\nimport \"log\"\n\nfunc main() { log.Fatal(1) }", "", ""},

		{"panic", "internal/a/a.go", "package a\n\nfunc f() { go func() { panic(1) }() }", "3 panic", "return an error"},
		{"an executable panics", "cmd/a/a.go", "package main\n\nfunc main() { panic(1) }", "", ""},
		{"a test helper panics", "internal/a/atest/a.go", "package atest\n\nfunc F() { panic(1) }", "", ""},
		{"a fake program prints", "internal/a/fakeb/a.go", "package fakeb\n\nfunc F() { println(1) }", "", ""},
		{"a test panics", "internal/a/a_test.go", "package a\n\nfunc f() { panic(1) }", "", ""},
		{"a panic is recovered", "internal/a/a.go", "package a\n\nfunc f() { defer func() { _ = recover() }() }", "", ""},

		{"cgo", "internal/a/a.go", "package a\n\n// int x;\nimport \"C\"", "4 cgo", `internal/a calls C (it imports "C")`},
		{"cgo below a listed package", "internal/tcc/a/a.go", "package a\n\nimport \"C\"", "3 cgo", "internal/tcc/a calls C"},
		{"cgo in an executable", "cmd/a/a.go", "package main\n\nimport \"C\"\n\nfunc main() {}", "3 cgo", ""},
		{"a binding to C", "internal/a/a.go", "package a\n\nimport _ \"go.mitchellh.com/libghostty\"", "3 cgo", `it imports "go.mitchellh.com/libghostty"`},
		{"cgo in a listed package", "internal/tcc/a.go", "package tcc\n\nimport \"C\"", "", ""},
		{"a binding to C in a listed package", "internal/store/terminal/a.go", "package terminal\n\nimport _ \"go.mitchellh.com/libghostty\"", "", ""},

		{"pageapi.Unavailable in a command", "internal/command/a.go", "package command\n\nimport \"" + module + "pluginsdk/pageapi\"\n\nvar e = pageapi.Errorf(pageapi.Unavailable, \"\")", "5 unavailable", "a refusal names pageapi.Unavailable; return Passing(...)"},
		{"pageapi.Unavailable under another name", "internal/command/a.go", "package command\n\nimport p \"" + module + "pluginsdk/pageapi\"\n\nvar e = p.Unavailable", "5 unavailable", ""},
		{"ErrUnavailable in a command", "internal/command/a.go", "package command\n\nimport \"fmt\"\n\nvar e = fmt.Errorf(\"%w\", ErrUnavailable)", "5 unavailable", "a refusal names ErrUnavailable"},
		{"Passing itself", "internal/command/passing.go", "package command\n\nimport \"" + module + "pluginsdk/pageapi\"\n\nvar e, k = pageapi.Unavailable, ErrUnavailable", "", ""},
		{"another package's ErrUnavailable", "internal/command/a.go", "package command\n\nimport \"errors\"\n\nvar e = errors.ErrUnavailable", "", ""},
		{"pageapi.Unavailable outside the commands", "internal/pageop/a.go", "package pageop\n\nimport \"" + module + "pluginsdk/pageapi\"\n\nvar e = pageapi.Unavailable", "", ""},
		{"a command's test", "internal/command/a_test.go", "package command\n\nvar e = ErrUnavailable", "", ""},

		{"CodeUnavailable for a refusal", "internal/api/a.go", "package api\n\nimport \"connectrpc.com/connect\"\n\nvar c = connect.CodeUnavailable", "5 out-of-reach", "which the window takes for the daemon out of reach"},
		{"CodeUnavailable in a store", "internal/store/x/a.go", "package x\n\nimport \"connectrpc.com/connect\"\n\nfunc f() error { return connect.NewError(connect.CodeUnavailable, nil) }", "5 out-of-reach", "reachesElsewhere"},
		{"CodeUnavailable of a store that closes", "internal/api/a.go", "package api\n\nimport (\n\t\"errors\"\n\n\t\"connectrpc.com/connect\"\n)\n\nfunc f(err error) connect.Code {\n\tswitch {\n\tcase errors.Is(err, x.ErrClosed):\n\t\treturn connect.CodeUnavailable\n\t}\n\tif errors.Is(err, y.ErrClosed) {\n\t\treturn connect.CodeUnavailable\n\t}\n\treturn 0\n}", "", ""},
		{"CodeUnavailable read", "internal/api/a.go", "package api\n\nimport \"connectrpc.com/connect\"\n\nfunc f(c connect.Code) bool {\n\tswitch c {\n\tcase connect.CodeUnavailable:\n\t}\n\treturn c == connect.CodeUnavailable\n}", "", ""},
		{"CodeUnavailable of another service", "internal/api/gh.go", "package api\n\nimport \"connectrpc.com/connect\"\n\nvar c = connect.CodeUnavailable", "", ""},
		{"CodeUnavailable outside the refusers", "internal/pageop/a.go", "package pageop\n\nimport \"connectrpc.com/connect\"\n\nvar c = connect.CodeUnavailable", "", ""},
		{"a store's refusal that waits", "internal/store/x/a.go", "package x\n\nimport \"fmt\"\n\nvar e = fmt.Errorf(\"%w: thread %s is starting\", ErrFailedPrecondition, id)", "5 passing-words", "list it in wordsThatDoNotPass"},
		{"another store's refusal that waits", "internal/api/a.go", "package api\n\nimport \"fmt\"\n\nvar e = fmt.Errorf(\"a fetch is in progress: %w\", x.ErrFailedPrecondition)", "5 passing-words", "refuse.Passing"},
		{"a connect refusal that waits", "internal/command/a.go", "package command\n\nimport (\n\t\"errors\"\n\n\t\"connectrpc.com/connect\"\n)\n\nvar e = connect.NewError(connect.CodeFailedPrecondition, errors.New(\"the index is still loading\"))", "9 passing-words", "still loading"},
		{"a refusal that does not wait", "internal/store/x/a.go", "package x\n\nimport \"fmt\"\n\nvar e = fmt.Errorf(\"%w: thread %s is archived\", ErrFailedPrecondition, id)", "", ""},
		{"words in what is no refusal", "internal/store/x/a.go", "package x\n\nimport \"fmt\"\n\nvar e = fmt.Errorf(\"claude is starting: %w\", err)", "", ""},
		{"words listed as not passing", "internal/store/thread/setup_actions.go", "package thread\n\nimport \"fmt\"\n\nvar e = fmt.Errorf(\"%w: Claude is starting; interrupt it instead\", ErrFailedPrecondition)", "", ""},
		{"a marked refusal", "internal/store/x/a.go", "package x\n\nimport \"" + module + "internal/refuse\"\n\nvar e = refuse.Passing(\"%w: thread %s is starting\", ErrFailedPrecondition, id)", "", ""},

		{"generated code", "gen/go/a.go", "package a\n\nfunc f() { panic(1) }", "", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			files := map[string]string{tc.file: tc.text, "main.go": "package main\n"}
			got := lint(t, files)
			if tc.want == "" {
				if len(got) > 0 {
					t.Errorf("got %q, want none", got)
				}
				return
			}
			line, rule, _ := strings.Cut(tc.want, " ")
			if len(got) != 1 || !strings.HasPrefix(got[0], tc.file+":"+line+": ") || !strings.HasSuffix(got[0], " ("+rule+")") || !strings.Contains(got[0], tc.says) {
				t.Errorf("got %q, want one at line %s, with %q, of the rule %s", got, line, tc.says, rule)
			}
		})
	}
}

// TestLoadNothing: run from elsewhere, it says so instead of passing.
func TestLoadNothing(t *testing.T) {
	if _, err := load(t.TempDir()); err == nil {
		t.Error("no error without Go files")
	}
}

// TestCgoPackages: a package that no longer calls C leaves the list.
func TestCgoPackages(t *testing.T) {
	files, err := load("../..")
	if err != nil {
		t.Fatal(err)
	}
	calls := map[string]bool{}
	for _, f := range files {
		for _, i := range f.Imports {
			if isC(imported(i)) {
				calls[f.dir] = true
			}
		}
	}
	got, want := slices.Sorted(maps.Keys(calls)), slices.Sorted(maps.Keys(cgoPackages))
	if !slices.Equal(got, want) {
		t.Errorf("the packages that call C are %q, cgoPackages has %q", got, want)
	}
}

// TestRefusalExceptions: a file that no longer says what its entry lets it say leaves the list.
func TestRefusalExceptions(t *testing.T) {
	read := func(name string) string {
		b, err := os.ReadFile(filepath.Join("../..", name))
		if err != nil {
			t.Fatal(err)
		}
		return string(b)
	}
	for name := range reachesElsewhere {
		if !strings.Contains(read(name), "connect.CodeUnavailable") {
			t.Errorf("%s answers no connect.CodeUnavailable: take it out of reachesElsewhere", name)
		}
	}
	for entry := range wordsThatDoNotPass {
		name, words, _ := strings.Cut(entry, ": ")
		if !strings.Contains(read(name), words) {
			t.Errorf("%s says no %q: take it out of wordsThatDoNotPass", name, words)
		}
	}
}
