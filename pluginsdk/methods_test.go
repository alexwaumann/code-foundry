package pluginsdk

import (
	"go/ast"
	"go/parser"
	"go/token"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"
)

// TestMethodsDeclared holds Methods to the Method constants: a method without its types
// in the table is one whose names nobody checks.
func TestMethodsDeclared(t *testing.T) {
	files, err := filepath.Glob("*.go")
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	fset := token.NewFileSet()
	for _, name := range files {
		if strings.HasSuffix(name, "_test.go") {
			continue
		}
		f, err := parser.ParseFile(fset, name, nil, 0)
		if err != nil {
			t.Fatal(err)
		}
		ast.Inspect(f, func(n ast.Node) bool {
			spec, ok := n.(*ast.ValueSpec)
			if !ok {
				return true
			}
			for i, id := range spec.Names {
				if strings.HasPrefix(id.Name, "Method") && i < len(spec.Values) {
					if lit, ok := spec.Values[i].(*ast.BasicLit); ok {
						value, _ := strconv.Unquote(lit.Value)
						names = append(names, value)
					}
				}
			}
			return true
		})
	}
	var declared []string
	for _, m := range Methods() {
		if slices.Contains(declared, m.Name) {
			t.Errorf("%s is in Methods twice", m.Name)
		}
		declared = append(declared, m.Name)
		if m.Notification && m.Result != nil {
			t.Errorf("%s is a notification with a result", m.Name)
		}
	}
	slices.Sort(names)
	slices.Sort(declared)
	if !slices.Equal(names, declared) {
		t.Errorf("Methods has %v\nthe constants are %v", declared, names)
	}
}
