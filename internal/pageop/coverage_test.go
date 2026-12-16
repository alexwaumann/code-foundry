package pageop_test

import (
	"errors"
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"go/types"
	"io/fs"
	"maps"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"

	"google.golang.org/protobuf/reflect/protoreflect"
	"google.golang.org/protobuf/reflect/protoregistry"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/all"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// Whatever the daemon can tell, a page, a plugin and the command line can read: as a resource
// declared in pluginsdk/pageapi, watched where it changes. This test keeps that so. It finds
// what the daemon can tell in the three places that show it, and coverage_list_test.go has to
// name each once:
//
//	rpc Gh.GetViewer      every rpc in proto/
//	topic gh.Polled       every type published on the bus
//	verb usage.show       every command that only reads
//
// What a store knows and shows in none of them is out of its sight, but then nobody reads it
// in the app either.
func TestEveryReadIsPublic(t *testing.T) {
	found := map[string]source{}
	maps.Copy(found, rpcs(t))
	maps.Copy(found, topics(t))
	maps.Copy(found, verbs(t))
	for _, problem := range uncovered(found, listed, pageapi.Resource) {
		t.Error(problem)
	}
}

// source is a place that shows something the daemon knows.
type source struct {
	// live: it says when that changes, so that its resource must be one to watch.
	live bool
}

// lists is coverage_list_test.go.
type lists struct {
	covered map[string][]string
	same    map[string]string
	changes []string
	private map[reason]map[string]string
	pending map[int]map[string]string
}

// uncovered is what is wrong with l, given what there is: a name in none of the lists or in
// two, one that is gone, and a resource that does not give what its entry says.
func uncovered(found map[string]source, l lists, resource func(name string, watch bool) (pageapi.Operation, error)) []string {
	var problems []string
	report := func(format string, args ...any) { problems = append(problems, fmt.Sprintf(format, args...)) }
	in := map[string][]string{}
	for name, resources := range l.covered {
		in[name] = append(in[name], "covered")
		if len(resources) == 0 {
			report("covered: %s names no resource", name)
		}
		live := false
		for _, r := range resources {
			if _, err := resource(r, false); err != nil {
				report("covered: %s: %v", name, err)
			}
			if _, err := resource(r, true); err == nil {
				live = true
			}
		}
		if found[name].live && !live {
			report("covered: %s says when something changes, and none of %s can be watched", name, strings.Join(resources, ", "))
		}
	}
	for name, as := range l.same {
		in[name] = append(in[name], "same")
		if _, ok := found[as]; !ok || l.same[as] != "" {
			report("same: %s is the same as %s, which has no entry of its own", name, as)
		}
	}
	for _, name := range l.changes {
		in[name] = append(in[name], "changes")
	}
	for why, entries := range l.private {
		for name, note := range entries {
			in[name] = append(in[name], "private "+string(why))
			if note == "" {
				report("private: %s says nothing about why", name)
			}
		}
	}
	for step, entries := range l.pending {
		for name, note := range entries {
			in[name] = append(in[name], "pending "+strconv.Itoa(step))
			if note == "" {
				report("pending: %s does not say what is missing", name)
			}
		}
	}
	for name := range found {
		switch at := in[name]; len(at) {
		case 1:
		case 0:
			report("%s is new: declare a resource that gives what it tells (internal/pageop's package comment says how) and name it in covered, or say in coverage_list_test.go why it has none", name)
		default:
			slices.Sort(at)
			report("%s is listed %d times: %s", name, len(at), strings.Join(at, ", "))
		}
	}
	for name, at := range in {
		if _, ok := found[name]; !ok {
			report("%s is gone: take it out of %s", name, strings.Join(at, ", "))
		}
	}
	slices.Sort(problems)
	return problems
}

// What a resource gives of a record has to keep up with the record: a field that is added to
// the message is either added to the resource too, or listed as one it lacks.
func TestEveryFieldIsPublic(t *testing.T) {
	for name, r := range records {
		d, err := protoregistry.GlobalFiles.FindDescriptorByName(protoreflect.FullName("codefoundry.v1." + name))
		if err != nil {
			t.Errorf("records: %s: %v", name, err)
			continue
		}
		var fields []string
		all := d.(protoreflect.MessageDescriptor).Fields()
		for i := range all.Len() {
			fields = append(fields, all.Get(i).JSONName())
		}
		for _, problem := range unlisted(fields, r, hasPath) {
			t.Errorf("records: %s: %s", name, problem)
		}
	}
}

// hasPath reports that a resource gives what is at the path.
func hasPath(resource, path string) bool {
	op, err := pageapi.Resource(resource, false)
	return err == nil && slices.Contains(op.Paths(), path)
}

// record is how a resource gives a message.
type record struct {
	resource string
	at       string // the path of the record in the resource. Empty for the whole of it
	// as are the fields with another name or place: a path from at, or "resource path" for
	// another resource.
	as map[string]string
	// lacks are the fields that are to be added, by the step that does, as in pending.
	lacks map[int][]string
	// without are the fields that the resource needs not give, and why.
	without map[string]string
}

// unlisted is what is wrong with r for a message of these fields: one that the resource does
// not have and r does not account for, and what r says that is no longer so.
func unlisted(fields []string, r record, has func(resource, path string) bool) []string {
	var problems []string
	report := func(format string, args ...any) { problems = append(problems, fmt.Sprintf(format, args...)) }
	under := func(path string) string {
		if r.at == "" {
			return path
		}
		return r.at + "." + path
	}
	listed := map[string]bool{}
	list := func(field string) {
		if listed[field] {
			report("%s is listed twice", field)
		}
		listed[field] = true
		if !slices.Contains(fields, field) {
			report("%s is gone: take it out", field)
		}
	}
	for field, as := range r.as {
		list(field)
		resource, path, elsewhere := strings.Cut(as, " ")
		if !elsewhere {
			resource, path = r.resource, under(as)
		}
		if !has(resource, path) {
			report("%s is not in %s as %s", field, resource, path)
		}
	}
	for step, lacks := range r.lacks {
		for _, field := range lacks {
			list(field)
			if has(r.resource, under(field)) {
				report("%s has %s now: take it out of lacks %d", r.resource, field, step)
			}
		}
	}
	for field, why := range r.without {
		list(field)
		if why == "" {
			report("%s does not say why %s is without it", field, r.resource)
		}
	}
	for _, field := range fields {
		if !listed[field] && !has(r.resource, under(field)) {
			report("%s is not in %s: add it there, or say in coverage_list_test.go under which name it is or why it is not", field, r.resource)
		}
	}
	slices.Sort(problems)
	return problems
}

// rpcs are the methods of the daemon's services. One that streams to the client is live,
// unless what it streams is one answer.
func rpcs(t *testing.T) map[string]source {
	out := map[string]source{}
	protoregistry.GlobalFiles.RangeFilesByPackage("codefoundry.v1", func(f protoreflect.FileDescriptor) bool {
		for i := range f.Services().Len() {
			s := f.Services().Get(i)
			for j := range s.Methods().Len() {
				m := s.Methods().Get(j)
				name := "rpc " + strings.TrimSuffix(string(s.Name()), "Service") + "." + string(m.Name())
				out[name] = source{live: m.IsStreamingServer() && !slices.Contains(inParts, name)}
			}
		}
		return true
	})
	if len(out) == 0 {
		t.Fatal("no rpc found")
	}
	return out
}

// verbs are the commands that only read.
func verbs(t *testing.T) map[string]source {
	reg := command.NewRegistry()
	if err := all.Register(reg, all.Deps{Emitter: noWindows{}}); err != nil {
		t.Fatal(err)
	}
	out := map[string]source{}
	for _, c := range reg.List(command.Context{}, true) {
		if c.ReadOnly {
			out["verb "+c.Name] = source{}
		}
	}
	if len(out) == 0 {
		t.Fatal("no verb found")
	}
	return out
}

// topics are the types that the daemon's own packages publish on the bus. They are read from
// the source, since the bus has them only once somebody has published or listens.
func topics(t *testing.T) map[string]source {
	out := map[string]source{}
	root := ".."
	err := filepath.WalkDir(root, func(dir string, d fs.DirEntry, err error) error {
		// A package of fakes publishes what the real one does.
		if err != nil || !d.IsDir() {
			return err
		}
		if d.Name() == "testdata" || dir != root && strings.HasSuffix(d.Name(), "test") {
			return filepath.SkipDir
		}
		names, err := published(dir)
		for _, n := range names {
			out["topic "+n] = source{live: true}
		}
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(out) == 0 {
		t.Fatal("no topic found")
	}
	return out
}

const busPath = "github.com/alexwaumann/code-foundry/internal/bus"

// published are the types that the package in dir publishes: the T of every bus.Publish[T], or
// the type of what it is given. What other packages declare is not looked up, which keeps this
// fast, so an event of another package's type is published by naming it.
func published(dir string) ([]string, error) {
	fset := token.NewFileSet()
	paths, err := filepath.Glob(filepath.Join(dir, "*.go"))
	if err != nil {
		return nil, err
	}
	var files []*ast.File
	var busNames []string // what each file calls the bus package, or ""
	uses := false
	for _, p := range paths {
		if strings.HasSuffix(p, "_test.go") {
			continue
		}
		f, err := parser.ParseFile(fset, p, nil, parser.SkipObjectResolution)
		if err != nil {
			return nil, err
		}
		name := ""
		for _, imp := range f.Imports {
			if imp.Path.Value == strconv.Quote(busPath) {
				name = "bus"
				if imp.Name != nil {
					name = imp.Name.Name
				}
				uses = true
			}
		}
		files, busNames = append(files, f), append(busNames, name)
	}
	if !uses {
		return nil, nil
	}
	info := types.Info{Types: map[ast.Expr]types.TypeAndValue{}, Defs: map[*ast.Ident]types.Object{}, Uses: map[*ast.Ident]types.Object{}, Instances: map[*ast.Ident]types.Instance{}}
	conf := types.Config{Importer: nothingImported{}, FakeImportC: true, Error: func(error) {}}
	_, _ = conf.Check(dir, fset, files, &info) // full of errors about the imports, and right about the rest

	var out []string
	var errs []error
	add := func(at token.Pos, typ types.Type) {
		if ptr, ok := typ.(*types.Pointer); ok {
			typ = ptr.Elem()
		}
		named, ok := typ.(*types.Named)
		if !ok || named.Obj().Pkg() == nil {
			errs = append(errs, fmt.Errorf("%s: cannot tell what is published: write bus.Publish[T]", fset.Position(at)))
			return
		}
		out = append(out, filepath.Base(dir)+"."+named.Obj().Name())
	}
	// publishers are the package's own functions that publish a type parameter.
	publishers := map[types.Object]bool{}
	for i, f := range files {
		ast.Inspect(f, func(n ast.Node) bool {
			call, ok := n.(*ast.CallExpr)
			if !ok {
				return true
			}
			fun, explicit := call.Fun, ast.Expr(nil)
			if ix, ok := fun.(*ast.IndexExpr); ok {
				fun, explicit = ix.X, ix.Index
			}
			sel, ok := fun.(*ast.SelectorExpr)
			if !ok || sel.Sel.Name != "Publish" || len(call.Args) != 2 {
				return true
			}
			if pkg, ok := sel.X.(*ast.Ident); !ok || busNames[i] == "" || pkg.Name != busNames[i] {
				return true
			}
			typ := info.TypeOf(call.Args[1])
			if explicit != nil {
				typ = info.TypeOf(explicit)
			}
			if _, ok := typ.(*types.TypeParam); ok {
				if d := enclosing(f, call.Pos()); d != nil {
					publishers[info.ObjectOf(d.Name)] = true
				}
				return true
			}
			add(call.Pos(), typ)
			return true
		})
	}
	for id, inst := range info.Instances {
		if publishers[info.Uses[id]] {
			for typ := range inst.TypeArgs.Types() {
				add(id.Pos(), typ)
			}
		}
	}
	return out, errors.Join(errs...)
}

// enclosing is the function of f around pos.
func enclosing(f *ast.File, pos token.Pos) *ast.FuncDecl {
	for _, d := range f.Decls {
		if fn, ok := d.(*ast.FuncDecl); ok && fn.Pos() <= pos && pos < fn.End() {
			return fn
		}
	}
	return nil
}

// nothingImported has no package to import.
type nothingImported struct{}

func (nothingImported) Import(path string) (*types.Package, error) {
	return nil, fmt.Errorf("%s is not looked up", path)
}

// The check finds each thing it is for.
func TestUncovered(t *testing.T) {
	resource := func(name string, watch bool) (pageapi.Operation, error) {
		if name != "a.read" && (name != "a.watch") || name == "a.read" && watch {
			return pageapi.Operation{}, errors.New("no " + name)
		}
		return pageapi.Operation{}, nil
	}
	found := map[string]source{"rpc A.Get": {}, "topic a.Event": {live: true}}
	tests := []struct {
		name string
		l    lists
		want string // in the one problem, or none
	}{
		{"all listed", lists{covered: map[string][]string{"rpc A.Get": {"a.read"}, "topic a.Event": {"a.read", "a.watch"}}}, ""},
		{"the same", lists{same: map[string]string{"rpc A.Get": "topic a.Event"}, changes: []string{"topic a.Event"}}, ""},
		{"new", lists{covered: map[string][]string{"rpc A.Get": {"a.read"}}}, "topic a.Event is new"},
		{"gone", lists{changes: []string{"rpc A.Get", "topic a.Event", "rpc A.Old"}}, "rpc A.Old is gone: take it out of changes"},
		{"twice", lists{changes: []string{"rpc A.Get", "topic a.Event"}, pending: map[int]map[string]string{11: {"rpc A.Get": "it"}}}, "rpc A.Get is listed 2 times: changes, pending 11"},
		{"no such resource", lists{covered: map[string][]string{"rpc A.Get": {"b.read"}}, changes: []string{"topic a.Event"}}, "no b.read"},
		{"not to be watched", lists{covered: map[string][]string{"rpc A.Get": {"a.read"}, "topic a.Event": {"a.read"}}}, "none of a.read can be watched"},
		{"no reason", lists{changes: []string{"rpc A.Get"}, private: map[reason]map[string]string{secret: {"topic a.Event": ""}}}, "says nothing about why"},
		{"the same as nothing", lists{same: map[string]string{"rpc A.Get": "rpc A.Old"}, changes: []string{"topic a.Event"}}, "no entry of its own"},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got := uncovered(found, tc.l, resource)
			if tc.want == "" && len(got) != 0 || tc.want != "" && (len(got) != 1 || !strings.Contains(got[0], tc.want)) {
				t.Errorf("problems = %q, want one with %q", got, tc.want)
			}
		})
	}
}

func TestUnlisted(t *testing.T) {
	has := func(resource, path string) bool {
		return resource == "a.list" && (path == "rows.id" || path == "rows.title") || resource == "b.list" && path == "owner"
	}
	fields := []string{"id", "name", "owner", "age"}
	full := func() record {
		return record{
			resource: "a.list", at: "rows",
			as:      map[string]string{"name": "title", "owner": "b.list owner"},
			lacks:   map[int][]string{12: {"age"}},
			without: map[string]string{},
		}
	}
	tests := []struct {
		name   string
		change func(*record)
		want   string // in the one problem, or none
	}{
		{"all listed", func(*record) {}, ""},
		{"not needed", func(r *record) { r.lacks, r.without = nil, map[string]string{"age": "as born"} }, ""},
		{"new", func(r *record) { r.lacks = nil }, "age is not in a.list"},
		{"gone", func(r *record) { r.without["size"] = "as age" }, "size is gone"},
		{"no longer lacking", func(r *record) { r.lacks[12] = append(r.lacks[12], "id") }, "a.list has id now"},
		{"not under that name", func(r *record) { r.as["name"] = "label" }, "name is not in a.list as rows.label"},
		{"not in the other", func(r *record) { r.as["owner"] = "b.list boss" }, "owner is not in b.list as boss"},
		{"twice", func(r *record) { r.without["age"] = "as born" }, "age is listed twice"},
		{"no reason", func(r *record) { r.lacks, r.without = nil, map[string]string{"age": ""} }, "does not say why"},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			r := full()
			tc.change(&r)
			got := unlisted(fields, r, has)
			if tc.want == "" && len(got) != 0 || tc.want != "" && (len(got) != 1 || !strings.Contains(got[0], tc.want)) {
				t.Errorf("problems = %q, want one with %q", got, tc.want)
			}
		})
	}
}
