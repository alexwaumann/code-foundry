package pluginsdk_test

import (
	"bytes"
	"cmp"
	"flag"
	"fmt"
	"go/ast"
	"go/parser"
	"go/printer"
	"go/token"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/pluginsdk"
)

var (
	update   = flag.Bool("update", false, "write api/*.txt for what was added")
	breaking = flag.Bool("breaking", false, "with -update: also for what was removed or changed")
)

// outside is what the doc of a name of pageapi says that only the app uses.
const outside = "Outside the promise"

// The packages that a plugin's author imports. What they export is what the module promises to
// keep (doc.go), so each has it in a file of api/, and a change of it is a change of that file.
var authored = []struct {
	dir string
	// strict: each field and each constant has a doc of its own, and the file has what the docs
	// begin with. pageapi's types are the JSON of the operations, whose fields the reference of
	// the plugin skill describes together.
	strict bool
}{{".", true}, {"plugintest", true}, {"pageapi", false}}

// TestAPI holds the exported names of the authors' packages to api/*.txt and to the rules of the
// surface: every name has a doc, nothing of pluginsdk/unstable shows in one, and no variable can
// be set by whoever imports it but for the errors that are compared and pageapi's operations.
//
// To change the surface, run `make sdk-api` and read what it does to the files. It refuses to
// take a line out: that breaks plugins, needs the next major version of the module once the
// first is released, and `make sdk-api BREAKING=1`.
func TestAPI(t *testing.T) {
	for _, pkg := range authored {
		name := pkg.dir
		if name == "." {
			name = "pluginsdk"
		}
		t.Run(name, func(t *testing.T) {
			s := readSurface(t, pkg.dir, pkg.strict)
			for _, p := range s.problems {
				t.Error(p)
			}
			file := filepath.Join("api", name+".txt")
			b, err := os.ReadFile(file)
			if err != nil && !*update {
				t.Fatal(err)
			}
			was, is := string(b), s.text(pkg.strict)
			if was == is {
				return
			}
			gone, added := difference(declarations(was), declarations(is)), difference(declarations(is), declarations(was))
			switch {
			case !*update:
				t.Errorf("%s is not what the package exports. Run make sdk-api, and commit it if the change is meant.\nadded:\n%s\ngone or changed:\n%s", file, list(added), list(gone))
			case len(gone) > 0 && !*breaking:
				t.Errorf("a plugin that uses one of these does not build any more:\n%s\nKeep it, or break it on purpose: make sdk-api BREAKING=1", list(gone))
			default:
				if err := os.WriteFile(file, []byte(is), 0o644); err != nil {
					t.Fatal(err)
				}
			}
		})
	}
}

// One major version of the module is for one version of the protocol: v1 for 2, v2 for 3. So a
// plugin never gets another protocol from an update that says it breaks nothing.
func TestModuleVersion(t *testing.T) {
	b, err := os.ReadFile("go.mod")
	if err != nil {
		t.Fatal(err)
	}
	line, _, _ := strings.Cut(string(b), "\n")
	major := 1
	if m := regexp.MustCompile(`/v(\d+)$`).FindStringSubmatch(line); m != nil {
		major, _ = strconv.Atoi(m[1])
	}
	if pluginsdk.ProtocolVersion != major+1 {
		t.Errorf("%s: a v%d is for protocol %d, and this is protocol %d", line, major, major+1, pluginsdk.ProtocolVersion)
	}
}

// The rules hold for a package that breaks each of them.
func TestAPIRules(t *testing.T) {
	dir := t.TempDir()
	src := `package sdk

import "github.com/alexwaumann/code-foundry/pluginsdk/unstable/hostkit"

// Fine is fine. More about it.
type Fine struct {
	// ID names it.
	ID string ` + "`json:\"id\" doc:\"An \\\"id\\\".\"`" + `
	Bare int
	hidden int
}

type Undocumented int

func (Undocumented) Values() []string { return []string{"a", string(C)} }

// Doer does.
type Doer interface {
	// Do does it.
	Do() error
	own()
}

// Do does it.
func (f *Fine) Do(n, m int) (hostkit.Conn, error) { return nil, nil }

func (f Fine) Quiet() {}

func (h hidden) Exported() {}

// Known are the known ones.
var Known = []string{"a"}

// ErrGone is compared.
var ErrGone = hostkit.ErrClosed

// All sorts.
const (
	A, b = 1, 2
	C Undocumented = 3 // C is the third.
)

// Machine is a machine. Outside the promise: only the app uses it.
type Machine struct{ Wheel int }

// Turn turns.
func (Machine) Turn() {}
`
	if err := os.WriteFile(filepath.Join(dir, "sdk.go"), []byte(src), 0o644); err != nil {
		t.Fatal(err)
	}
	s := readSurface(t, dir, true)
	want := []string{
		"sdk.go:9: Fine.Bare has no doc",
		"sdk.go:13: Undocumented has no doc",
		"sdk.go:25: Fine.Do has a type of pluginsdk/unstable, which is outside the promise",
		"sdk.go:27: Fine.Quiet has no doc",
		"sdk.go:32: Known is a variable, which whoever imports the package can set: make it a function",
		"sdk.go:39: A has no doc",
	}
	var got []string
	for _, p := range s.problems {
		got = append(got, strings.TrimPrefix(p, dir+string(filepath.Separator)))
	}
	if !slices.Equal(got, want) {
		t.Errorf("problems:\n%s\nwant:\n%s", list(got), list(want))
	}
	const text = `const A = 1
const C Undocumented = 3
	C is the third.
type Doer interface{ Do; own }
	Doer does.
Doer.Do() error
	Do does it.
type Fine struct
	Fine is fine.
Fine.Bare int
Fine.ID string ` + "`json:\"id\"`" + `
	ID names it.
func (*Fine) Do(n, m int) (hostkit.Conn, error)
	Do does it.
func (Fine) Quiet()
type Undocumented int
Undocumented has "a"
Undocumented has 3
func (Undocumented) Values() []string
	Values are the values that the type has.
var ErrGone
	ErrGone is compared.
var Known
	Known are the known ones.

# Outside the promise: only the app uses these.
Machine
`
	if got := s.text(true); !strings.HasSuffix(got, "\n\n"+text) {
		t.Errorf("text:\n%s\nwant at its end:\n%s", got, text)
	}
}

func list(lines []string) string { return "\t" + strings.Join(lines, "\n\t") }

// declarations are the lines of a file of api/ that are no docs.
func declarations(text string) []string {
	var out []string
	for line := range strings.SplitSeq(text, "\n") {
		if line != "" && line[0] != '\t' && line[0] != '#' {
			out = append(out, line)
		}
	}
	return out
}

func difference(a, b []string) []string {
	return slices.DeleteFunc(slices.Clone(a), func(s string) bool { return slices.Contains(b, s) })
}

// surface is what a package exports.
type surface struct {
	fset  *token.FileSet
	names []exported
	// apart are the names that are outside the promise.
	apart    []string
	problems []string
}

// exported is one exported name: of the package, or a field or method of a type of it.
type exported struct {
	// key is what sorts it: a type's fields and methods stand below it.
	key string
	// line is its declaration.
	line, doc string
}

func (s *surface) text(docs bool) string {
	var b strings.Builder
	b.WriteString("# What the package exports, as `make sdk-api` writes it. A line that goes or changes breaks plugins.\n\n")
	for _, n := range s.names {
		b.WriteString(n.line + "\n")
		if docs && n.doc != "" {
			b.WriteString("\t" + n.doc + "\n")
		}
	}
	if len(s.apart) > 0 {
		b.WriteString("\n# " + outside + ": only the app uses these.\n" + strings.Join(s.apart, "\n") + "\n")
	}
	return b.String()
}

func parseDir(t *testing.T, fset *token.FileSet, dir string) []*ast.File {
	t.Helper()
	paths, err := filepath.Glob(filepath.Join(dir, "*.go"))
	if err != nil || len(paths) == 0 {
		t.Fatalf("no source in %s: %v", dir, err)
	}
	var out []*ast.File
	for _, p := range paths {
		if strings.HasSuffix(p, "_test.go") {
			continue
		}
		f, err := parser.ParseFile(fset, p, nil, parser.ParseComments|parser.SkipObjectResolution)
		if err != nil {
			t.Fatal(err)
		}
		out = append(out, f)
	}
	return out
}

func readSurface(t *testing.T, dir string, strict bool) *surface {
	t.Helper()
	s := &surface{fset: token.NewFileSet()}
	files := parseDir(t, s.fset, dir)
	r := reader{surface: s, strict: strict, consts: map[string]string{}, apart: map[string]bool{}}
	r.shared = parseDir(t, s.fset, filepath.Join("unstable", "hostkit"))
	r.constants("hostkit.", r.shared)
	r.constants("", files)
	// The types that are outside the promise first: their methods are too.
	for _, f := range files {
		for _, d := range f.Decls {
			if g, ok := d.(*ast.GenDecl); ok && g.Tok == token.TYPE {
				for _, spec := range g.Specs {
					ts := spec.(*ast.TypeSpec)
					r.apart[ts.Name.Name] = isApart(docOf(ts.Doc, g.Doc))
				}
			}
		}
	}
	for _, f := range files {
		for _, d := range f.Decls {
			switch d := d.(type) {
			case *ast.FuncDecl:
				r.function(d)
			case *ast.GenDecl:
				for _, spec := range d.Specs {
					switch spec := spec.(type) {
					case *ast.ValueSpec:
						r.values(d, spec)
					case *ast.TypeSpec:
						r.typ(d, spec)
					}
				}
			}
		}
	}
	slices.SortStableFunc(s.names, func(a, b exported) int { return cmp.Compare(a.key, b.key) })
	slices.Sort(s.apart)
	return s
}

type reader struct {
	*surface
	strict bool
	// shared is the source of hostkit.
	shared []*ast.File
	// consts are the values of the package's constants, and of hostkit's as hostkit.X.
	consts map[string]string
	// apart are the types that are outside the promise.
	apart map[string]bool
}

func (r *reader) constants(prefix string, files []*ast.File) {
	for _, f := range files {
		for _, d := range f.Decls {
			if g, ok := d.(*ast.GenDecl); ok && g.Tok == token.CONST {
				for _, spec := range g.Specs {
					c := spec.(*ast.ValueSpec)
					for i, n := range c.Names {
						if i < len(c.Values) {
							r.consts[prefix+n.Name] = r.print(c.Values[i])
						}
					}
				}
			}
		}
	}
}

func (r *reader) problem(at token.Pos, format string, a ...any) {
	p := r.fset.Position(at)
	r.problems = append(r.problems, fmt.Sprintf("%s:%d: %s", p.Filename, p.Line, fmt.Sprintf(format, a...)))
}

// add puts a name on the list. key is the name, with that of its type before it.
func (r *reader) add(at token.Pos, key, sort, line, doc string) {
	if doc == "" {
		r.problem(at, "%s has no doc", key)
	}
	r.names = append(r.names, exported{key: sort, line: line, doc: firstSentence(doc)})
}

// promised refuses a declaration whose type is of unstable.
func (r *reader) promised(at token.Pos, key string, types ...ast.Node) {
	for _, n := range types {
		if n != nil && strings.Contains(r.print(n), "hostkit.") {
			r.problem(at, "%s has a type of pluginsdk/unstable, which is outside the promise", key)
			return
		}
	}
}

func (r *reader) values(g *ast.GenDecl, spec *ast.ValueSpec) {
	doc := docOf(spec.Doc, spec.Comment)
	if doc == "" && (!g.Lparen.IsValid() || g.Tok == token.VAR || !r.strict) {
		doc = docOf(g.Doc)
	}
	typ, _ := spec.Type.(*ast.Ident)
	isOutside := isApart(doc) || typ != nil && r.apart[typ.Name]
	for i, n := range spec.Names {
		if !n.IsExported() {
			continue
		}
		if isOutside {
			r.surface.apart = append(r.surface.apart, n.Name)
			continue
		}
		line := g.Tok.String() + " " + n.Name
		if spec.Type != nil {
			line += " " + r.print(spec.Type)
			r.promised(n.Pos(), n.Name, spec.Type)
		}
		switch {
		case g.Tok == token.CONST && i < len(spec.Values):
			value := r.print(spec.Values[i])
			if v, ok := r.consts[value]; ok {
				value = v
			}
			line += " = " + value
		case g.Tok == token.VAR:
			op, ok := r.operation(spec, i)
			if ok {
				line += " = " + op
				doc = "An operation says it in its declaration."
			} else if !strings.HasPrefix(n.Name, "Err") {
				r.problem(n.Pos(), "%s is a variable, which whoever imports the package can set: make it a function", n.Name)
			}
		}
		r.add(n.Pos(), n.Name, group(g.Tok)+n.Name, line, doc)
	}
}

// group sorts the kinds of declarations: a type has its functions below it.
func group(tok token.Token) string {
	return map[token.Token]string{token.CONST: "1 ", token.TYPE: "2 ", token.FUNC: "3 ", token.VAR: "4 "}[tok]
}

// operation is the declaration of one of pageapi's operations without its text: its kind, its
// types, its name and who may call it.
func (r *reader) operation(spec *ast.ValueSpec, i int) (string, bool) {
	if i >= len(spec.Values) {
		return "", false
	}
	call, ok := spec.Values[i].(*ast.CallExpr)
	if !ok || len(call.Args) < 3 {
		return "", false
	}
	if _, ok := call.Fun.(*ast.IndexListExpr); !ok {
		return "", false
	}
	return fmt.Sprintf("%s(%s, %s)", r.print(call.Fun), r.print(call.Args[0]), r.print(call.Args[1])), true
}

func (r *reader) function(d *ast.FuncDecl) {
	if !d.Name.IsExported() {
		return
	}
	key, sort, head := d.Name.Name, group(token.FUNC)+d.Name.Name, "func "
	if d.Recv != nil {
		recv := d.Recv.List[0].Type
		base := receiver(recv)
		if !ast.IsExported(base) || r.apart[base] {
			return
		}
		key, sort = base+"."+key, group(token.TYPE)+base+" "+group(token.FUNC)+d.Name.Name
		head += "(" + r.print(recv) + ") "
	}
	doc := docOf(d.Doc)
	if isApart(doc) {
		r.surface.apart = append(r.surface.apart, key)
		return
	}
	line := head + d.Name.Name + strings.TrimPrefix(r.print(d.Type), "func")
	if words := r.words(d); len(words) > 0 {
		doc = cmp.Or(doc, "Values are the values that the type has.")
		// Each has its line, since one can come but none can go.
		for _, w := range words {
			r.names = append(r.names, exported{key: sort, line: receiver(d.Recv.List[0].Type) + " has " + w})
		}
	}
	r.promised(d.Pos(), key, d.Type)
	r.add(d.Pos(), key, sort, line, doc)
}

// words are what a type's Values method returns: the words of a closed set.
func (r *reader) words(d *ast.FuncDecl) []string {
	if d.Recv == nil || d.Name.Name != "Values" || len(d.Body.List) != 1 {
		return nil
	}
	ret, ok := d.Body.List[0].(*ast.ReturnStmt)
	if !ok || len(ret.Results) != 1 {
		return nil
	}
	lit, ok := ret.Results[0].(*ast.CompositeLit)
	if !ok {
		return []string{r.print(ret.Results[0])} // those of another type, and more
	}
	var out []string
	for _, e := range lit.Elts {
		if call, ok := e.(*ast.CallExpr); ok && len(call.Args) == 1 { // string(ArgBool)
			e = call.Args[0]
		}
		word := r.print(e)
		out = append(out, cmp.Or(r.consts[word], word))
	}
	return out
}

func (r *reader) typ(g *ast.GenDecl, spec *ast.TypeSpec) {
	name := spec.Name.Name
	if !spec.Name.IsExported() {
		return
	}
	if r.apart[name] {
		r.surface.apart = append(r.surface.apart, name)
		return
	}
	sort := group(token.TYPE) + name
	head := "type " + name
	if spec.TypeParams != nil {
		var params []string
		for _, f := range spec.TypeParams.List {
			var names []string
			for _, n := range f.Names {
				names = append(names, n.Name)
			}
			params = append(params, strings.Join(names, ", ")+" "+r.print(f.Type))
		}
		head += "[" + strings.Join(params, ", ") + "]"
	}
	if spec.Assign.IsValid() {
		head += " ="
	}
	doc := docOf(spec.Doc, spec.Comment, g.Doc)
	switch t := spec.Type.(type) {
	case *ast.StructType:
		r.add(spec.Pos(), name, sort, head+" struct", doc)
		r.fields(name, sort, t.Fields)
	case *ast.InterfaceType:
		// All its methods in one line: who implements it lacks one that is added.
		methods := []string{}
		for _, m := range t.Methods.List {
			for _, n := range m.Names {
				methods = append(methods, n.Name)
			}
		}
		r.add(spec.Pos(), name, sort, head+" interface{ "+strings.Join(methods, "; ")+" }", doc)
		r.fields(name, sort, t.Methods)
	default:
		r.add(spec.Pos(), name, sort, head+" "+r.print(spec.Type), doc)
		if spec.Assign.IsValid() {
			r.alias(name, sort, r.print(spec.Type))
			return
		}
		r.promised(spec.Pos(), name, spec.Type)
	}
}

// alias puts the fields and methods of a type of hostkit on the list under the name that authors
// have it by: they are part of the promise.
func (r *reader) alias(name, sort, of string) {
	of, ok := strings.CutPrefix(of, "hostkit.")
	if !ok {
		return
	}
	for _, f := range r.shared {
		for _, d := range f.Decls {
			switch d := d.(type) {
			case *ast.GenDecl:
				for _, spec := range d.Specs {
					if ts, ok := spec.(*ast.TypeSpec); ok && ts.Name.Name == of {
						if st, ok := ts.Type.(*ast.StructType); ok {
							r.fields(name, sort, st.Fields)
						}
					}
				}
			case *ast.FuncDecl:
				if d.Recv != nil && receiver(d.Recv.List[0].Type) == of {
					r.function(d)
				}
			}
		}
	}
}

// fields are those of a struct, or the methods of an interface.
func (r *reader) fields(name, sort string, list *ast.FieldList) {
	for _, f := range list.List {
		typ := r.print(f.Type)
		doc := docOf(f.Doc, f.Comment)
		if len(f.Names) == 0 {
			r.names = append(r.names, exported{key: sort + " 0 " + typ, line: name + " embeds " + typ})
			r.promised(f.Pos(), name, f.Type)
			continue
		}
		if f.Tag != nil {
			// The text of a doc tag may change.
			tag := strings.TrimSpace(docTag.ReplaceAllString(strings.Trim(f.Tag.Value, "`"), ""))
			typ += " `" + tag + "`"
		}
		for _, n := range f.Names {
			if !n.IsExported() {
				continue
			}
			line := name + "." + n.Name + " " + typ
			if fn, ok := f.Type.(*ast.FuncType); ok && f.Tag == nil && !fn.Func.IsValid() {
				line = name + "." + n.Name + strings.TrimPrefix(typ, "func") // an interface's method
			}
			r.promised(n.Pos(), name+"."+n.Name, f.Type)
			if doc == "" && !r.strict {
				doc = "Its type says it."
			}
			r.add(n.Pos(), name+"."+n.Name, sort+" 1 "+n.Name, line, doc)
		}
	}
}

var docTag = regexp.MustCompile(`\bdoc:"(\\.|[^"\\])*"`)

// isApart says whether doc has the sentence that takes a name out of the promise.
func isApart(doc string) bool {
	return strings.Contains(strings.Join(strings.Fields(doc), " "), outside)
}

func receiver(e ast.Expr) string {
	switch e := e.(type) {
	case *ast.StarExpr:
		return receiver(e.X)
	case *ast.IndexExpr:
		return receiver(e.X)
	case *ast.IndexListExpr:
		return receiver(e.X)
	case *ast.Ident:
		return e.Name
	}
	return ""
}

func (r *reader) print(n ast.Node) string {
	var b bytes.Buffer
	if err := printer.Fprint(&b, token.NewFileSet(), n); err != nil {
		return err.Error()
	}
	return strings.Join(strings.Fields(b.String()), " ")
}

func docOf(groups ...*ast.CommentGroup) string {
	for _, g := range groups {
		if text := strings.TrimSpace(g.Text()); text != "" {
			return text
		}
	}
	return ""
}

// firstSentence is what a doc begins with, on one line.
func firstSentence(doc string) string {
	first, _, _ := strings.Cut(doc, "\n\n")
	first = strings.Join(strings.Fields(first), " ")
	if i := strings.Index(first, ". "); i >= 0 {
		return first[:i+1]
	}
	return first
}
