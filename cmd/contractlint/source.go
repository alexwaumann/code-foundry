package main

import (
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"path"
	"path/filepath"
	"reflect"
	"strconv"
	"strings"
)

const module = "github.com/alexwaumann/code-foundry/"

// source finds declarations in the Go files. A package is parsed when something of it is
// first asked for.
type source struct {
	root     string
	fset     *token.FileSet
	packages map[string][]*ast.File
	// places are of the types ("ThreadSummary"), their fields ("ThreadSummary.Name") and the
	// string literals, by their package's directory.
	places map[string]map[string]token.Pos
	// docs are the comments of the fields ("ThreadSummary.Name"), by their package's directory.
	docs map[string]map[string]string
	errs []error
}

func newSource(root string) *source {
	return &source{
		root: root, fset: token.NewFileSet(), packages: map[string][]*ast.File{},
		places: map[string]map[string]token.Pos{}, docs: map[string]map[string]string{},
	}
}

func (s *source) files(dir string) []*ast.File {
	if files, ok := s.packages[dir]; ok {
		return files
	}
	names, _ := filepath.Glob(filepath.Join(s.root, dir, "*.go"))
	var files []*ast.File
	for _, name := range names {
		if strings.HasSuffix(name, "_test.go") {
			continue
		}
		f, err := parser.ParseFile(s.fset, name, nil, parser.SkipObjectResolution|parser.ParseComments)
		if err != nil {
			s.errs = append(s.errs, err)
			continue
		}
		files = append(files, f)
	}
	if len(files) == 0 {
		s.errs = append(s.errs, fmt.Errorf("no Go files in %s: run it from the repository's root", dir))
	}
	s.packages[dir] = files
	return files
}

func (s *source) index(dir string) map[string]token.Pos {
	if at, ok := s.places[dir]; ok {
		return at
	}
	at := map[string]token.Pos{}
	docs := map[string]string{}
	add := func(name string, pos token.Pos) {
		if _, ok := at[name]; !ok {
			at[name] = pos
		}
	}
	for _, f := range s.files(dir) {
		ast.Inspect(f, func(n ast.Node) bool {
			switch n := n.(type) {
			case *ast.TypeSpec:
				add(n.Name.Name, n.Pos())
				if t, ok := n.Type.(*ast.StructType); ok {
					for _, field := range t.Fields.List {
						for _, name := range field.Names {
							add(n.Name.Name+"."+name.Name, name.Pos())
							docs[n.Name.Name+"."+name.Name] = strings.TrimSpace(field.Doc.Text() + " " + field.Comment.Text())
						}
					}
				}
			case *ast.BasicLit:
				if n.Kind == token.STRING {
					add(n.Value, n.Pos())
				}
			}
			return true
		})
	}
	s.places[dir] = at
	s.docs[dir] = docs
	return at
}

// doc is the comment of a field of t in its Go file, as one line.
func (s *source) doc(t reflect.Type, name string) string {
	s.index(directory(t))
	return strings.Join(strings.Fields(s.docs[directory(t)][t.Name()+"."+name]), " ")
}

func (s *source) decl(name string, pos token.Pos) decl {
	p := s.fset.Position(pos)
	file, _ := filepath.Rel(s.root, p.Filename)
	return decl{name: name, pos: position{file, p.Line}}
}

func directory(t reflect.Type) string { return strings.TrimPrefix(t.PkgPath(), module) }

func (s *source) typ(t reflect.Type) decl {
	return s.decl(t.Name(), s.index(directory(t))[t.Name()])
}

// field is where a field is, with the name of its type.
func (s *source) field(t reflect.Type, name string) decl {
	return s.decl(t.Name(), s.index(directory(t))[t.Name()+"."+name])
}

// literal is where the name of an operation or a command is written. Some are put together
// ("pane.focus."+direction, "theme.set-"+slot): then it is the longest beginning of it.
func (s *source) literal(dir, name string) decl {
	at := s.index(dir)
	for beginning := name; beginning != ""; {
		if pos, ok := at[strconv.Quote(beginning)]; ok {
			return s.decl(name, pos)
		}
		i := strings.LastIndexAny(beginning[:len(beginning)-1], ".-")
		beginning = beginning[:i+1]
	}
	return decl{name: name, pos: position{file: dir}}
}

// constants are the text constants of the plugin protocol in dir that are values: not a
// method's name ("thread/send"), a versioned capability's, a prefix ("flag:") or an environment
// variable's.
func (s *source) constants(dir string) []enum {
	var out []enum
	s.specs(dir, token.CONST, func(block []ast.Spec) {
		var here []enum
		var values []string
		for _, spec := range block {
			c := spec.(*ast.ValueSpec)
			for i, name := range c.Names {
				if i >= len(c.Values) || !name.IsExported() {
					continue
				}
				lit, ok := c.Values[i].(*ast.BasicLit)
				if !ok || lit.Kind != token.STRING {
					continue
				}
				value, _ := strconv.Unquote(lit.Value)
				if strings.ContainsAny(value, "/.: ") || strings.HasPrefix(name.Name, "Env") || strings.HasPrefix(name.Name, "Method") {
					continue
				}
				values = append(values, value)
				here = append(here, enum{decl: s.decl(path.Base(dir)+"."+name.Name, name.Pos()), values: []string{value}, untyped: c.Type == nil})
			}
		}
		for i := range here {
			here[i].beside = values
		}
		out = append(out, here...)
	})
	return out
}

// structs are the JSON objects that dir declares, but for those named in read, as far as their
// fields' types can be told from the source alone. They count as arguments: what the author
// of a plugin writes, such as its manifest.
func (s *source) structs(dir string, read map[string]bool) []object {
	var out []object
	s.specs(dir, token.TYPE, func(block []ast.Spec) {
		for _, spec := range block {
			t := spec.(*ast.TypeSpec)
			fields, ok := t.Type.(*ast.StructType)
			if !ok || read[t.Name.Name] {
				continue
			}
			o := object{decl: s.decl(path.Base(dir)+"."+t.Name.Name, t.Pos()), args: true}
			for _, f := range fields.Fields.List {
				if f.Tag == nil || len(f.Names) == 0 {
					continue
				}
				tag, _ := strconv.Unquote(f.Tag.Value)
				name, options, _ := strings.Cut(reflect.StructTag(tag).Get("json"), ",")
				if name == "" || name == "-" {
					continue
				}
				m := member{decl: s.decl(o.name, f.Pos()), kind: written(f.Type), optional: strings.Contains(options, "omit")}
				m.name = name
				if strings.Contains(options, "string") {
					m.kind = numeral
				}
				o.fields = append(o.fields, m)
			}
			if len(o.fields) > 0 {
				out = append(out, o)
			}
		}
	})
	return out
}

// written is the kind of a type in the source.
func written(t ast.Expr) kind {
	switch t := t.(type) {
	case *ast.StarExpr:
		return written(t.X)
	case *ast.ArrayType:
		if e, ok := t.Elt.(*ast.Ident); ok && e.Name == "byte" {
			return bytes
		}
		return list
	case *ast.SelectorExpr:
		if t.Sel.Name == "Time" {
			return moment
		}
	case *ast.Ident:
		switch t.Name {
		case "string":
			return text
		case "bool":
			return yesNo
		case "int", "int32", "int64", "float64", "uint64":
			return number
		}
	}
	return other
}

// keys are the keys of a map that dir declares under that name.
func (s *source) keys(dir, name string) []member {
	var out []member
	s.specs(dir, token.VAR, func(block []ast.Spec) {
		for _, spec := range block {
			v := spec.(*ast.ValueSpec)
			if len(v.Values) != 1 || v.Names[0].Name != name {
				continue
			}
			m, ok := v.Values[0].(*ast.CompositeLit)
			if !ok {
				continue
			}
			for _, e := range m.Elts {
				if key, ok := e.(*ast.KeyValueExpr).Key.(*ast.BasicLit); ok {
					fact, _ := strconv.Unquote(key.Value)
					out = append(out, member{decl: s.decl(fact, key.Pos()), kind: other})
				}
			}
		}
	})
	return out
}

func (s *source) specs(dir string, tok token.Token, each func([]ast.Spec)) {
	for _, f := range s.files(dir) {
		for _, d := range f.Decls {
			if g, ok := d.(*ast.GenDecl); ok && g.Tok == tok {
				each(g.Specs)
			}
		}
	}
}
