// Command codelint holds the app's Go code to the rules that its source alone can show: what a
// store imports, that library code neither prints nor panics, which packages call C, and that a
// refusal says whether it may pass (internal/refuse). It also
// keeps every file from naming a note of the folder that is gone (notes.go). `make go-lint` runs
// it, from the repository's root. It prints a line for each place that breaks a
// rule, with what to write instead and why, and then exits with 1. A rule that is wrong for a
// place is changed in rules.go, with the reason beside it.
package main

import (
	"cmp"
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
)

const module = "github.com/alexwaumann/code-foundry/"

func main() {
	files, err := load(".")
	if err != nil {
		fmt.Fprintln(os.Stderr, "codelint:", err)
		os.Exit(1)
	}
	found := check(files)
	named, err := checkNotes(".")
	if err != nil {
		fmt.Fprintln(os.Stderr, "codelint:", err)
		os.Exit(1)
	}
	found = append(found, named...)
	for _, p := range found {
		fmt.Println(p)
	}
	if len(found) > 0 {
		os.Exit(1)
	}
}

// file is one Go file of the app.
type file struct {
	*ast.File
	fset *token.FileSet
	// name is its path from the root, dir its package's directory.
	name, dir string
}

// library says whether the file is code that others import: not an executable's, and not a
// test helper's, which lives in <pkg>/<pkg>test or is a fake of a program.
func (f file) library() bool {
	base := path.Base(f.dir)
	return f.Name.Name != "main" && !strings.HasSuffix(base, "test") && !strings.HasPrefix(base, "fake")
}

// imports gives the import of a path, and the name the file has for it, or nil.
func (f file) imports(name string) (*ast.ImportSpec, string) {
	for _, i := range f.Imports {
		if imported(i) != name {
			continue
		}
		if i.Name != nil {
			return i, i.Name.Name
		}
		return i, path.Base(name)
	}
	return nil, ""
}

func imported(i *ast.ImportSpec) string {
	name, _ := strconv.Unquote(i.Path.Value)
	return name
}

// skipped are the directories without code of ours to check. gen/go is generated.
func skipped(name string) bool {
	base := path.Base(name)
	return name == "gen" || base == "node_modules" || base == "testdata" || strings.HasPrefix(base, ".") || strings.HasPrefix(base, "_")
}

// load parses every Go file under root but the tests, whatever its build tags are.
func load(root string) ([]file, error) {
	var files []file
	fset := token.NewFileSet()
	err := filepath.WalkDir(root, func(at string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		name, err := filepath.Rel(root, at)
		if err != nil {
			return err
		}
		name = filepath.ToSlash(name)
		if d.IsDir() {
			if name != "." && skipped(name) {
				return fs.SkipDir
			}
			return nil
		}
		if !strings.HasSuffix(name, ".go") || strings.HasSuffix(name, "_test.go") {
			return nil
		}
		f, err := parser.ParseFile(fset, at, nil, parser.SkipObjectResolution)
		if err != nil {
			return err
		}
		files = append(files, file{File: f, fset: fset, name: name, dir: path.Dir(name)})
		return nil
	})
	if err == nil && len(files) == 0 {
		err = fmt.Errorf("no Go files in %s: run it from the repository's root", root)
	}
	return files, err
}

// problem is a place that breaks a rule.
type problem struct {
	file       string
	line       int
	rule, text string
}

func (p problem) String() string {
	return fmt.Sprintf("%s:%d: %s (%s)", p.file, p.line, p.text, p.rule)
}

func check(files []file) []problem {
	var out []problem
	for _, f := range files {
		for _, r := range rules {
			r.check(f, func(at ast.Node, format string, args ...any) {
				out = append(out, problem{file: f.name, line: f.fset.Position(at.Pos()).Line, rule: r.name, text: fmt.Sprintf(format, args...)})
			})
		}
	}
	slices.SortFunc(out, func(a, b problem) int {
		return cmp.Or(cmp.Compare(a.file, b.file), cmp.Compare(a.line, b.line), cmp.Compare(a.rule, b.rule))
	})
	return out
}
