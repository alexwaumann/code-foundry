package main

import (
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"maps"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/capability"
	"github.com/alexwaumann/code-foundry/internal/client"
)

// What the CLI calls and a thread never gets to, by where it is.
var notInAThread = map[string]string{
	// It asks the daemon over the socket and without the thread's token (runningDaemon), as an
	// update also runs when there is no daemon.
	"update.go": "/codefoundry.v1.UpdateService/",
	// Client.WatchIntents, which only tests use.
	"command.go": codefoundryv1connect.UiServiceWatchIntentsProcedure,
}

// A thread's token opens exactly the procedures that the CLI calls when a thread runs it. This
// reads them from the source, as a call that a test does not make would else fail first in a
// sandboxed thread.
func TestThreadProcedures(t *testing.T) {
	called := map[string]string{} // by procedure, a place that calls it
	for _, dir := range []string{".", "../../internal/client"} {
		c, err := callsIn(dir)
		if err != nil {
			t.Fatal(err)
		}
		for _, bare := range c.bare {
			t.Errorf("%s: call the service's method here (c.Search.Get), so that this test sees which procedure it is", bare)
		}
		for procedure, places := range c.procedures {
			places = slices.DeleteFunc(places, func(at string) bool {
				file, _, _ := strings.Cut(filepath.Base(at), ":")
				except := notInAThread[file]
				return except != "" && strings.HasPrefix(procedure, except)
			})
			if len(places) > 0 {
				called[procedure] = places[0]
			}
		}
		if dir != "." {
			continue
		}
		if places := c.names["WatchIntents"]; places != nil {
			t.Errorf("%s: take WatchIntents out of notInAThread", places)
		}
		for _, name := range []string{"daemon", "connect", "connectDaemon"} {
			for _, at := range c.names[name] {
				if strings.HasPrefix(at, "update.go:") {
					t.Errorf("%s: this client has the thread's token: take update.go out of notInAThread", at)
				}
			}
		}
	}
	for _, procedure := range slices.Sorted(maps.Keys(called)) {
		if err := capability.AllowThread(procedure); err != nil {
			t.Errorf("%s: a thread's token does not open %s. Use a command. If none can do this, add the procedure to threadProcedures "+
				"(internal/capability/threads.go), and refuse a thread in its handler what the command refuses it", called[procedure], procedure)
		}
	}
	for _, procedure := range capability.ThreadProcedures() {
		if called[procedure] == "" {
			t.Errorf("the CLI does not call %s: take it out of threadProcedures (internal/capability/threads.go)", procedure)
		}
	}
}

// calls are what the source of a package does with a client.Client.
type calls struct {
	procedures map[string][]string // the places that call each
	bare       []string            // where a service is used other than for calling its method
	names      map[string][]string // where each name is selected
}

// callsIn reads the package in dir, without its tests.
func callsIn(dir string) (calls, error) {
	out := calls{procedures: map[string][]string{}, names: map[string][]string{}}
	files, err := filepath.Glob(filepath.Join(dir, "*.go"))
	if err != nil {
		return out, err
	}
	fset := token.NewFileSet()
	var parsed []*ast.File
	for _, name := range files {
		if strings.HasSuffix(name, "_test.go") {
			continue
		}
		f, err := parser.ParseFile(fset, name, nil, parser.SkipObjectResolution)
		if err != nil {
			return out, fmt.Errorf("parse %s: %w", name, err)
		}
		parsed = append(parsed, f)
	}
	clients := clientNames(parsed)
	at := func(n ast.Node) string {
		p := fset.Position(n.Pos())
		return fmt.Sprintf("%s:%d", filepath.Base(p.Filename), p.Line)
	}
	services := reflect.TypeFor[client.Client]()
	for _, f := range parsed {
		method := map[ast.Expr]bool{} // the services whose method is selected
		ast.Inspect(f, func(n ast.Node) bool {
			s, ok := n.(*ast.SelectorExpr)
			if !ok {
				return true
			}
			out.names[s.Sel.Name] = append(out.names[s.Sel.Name], at(s))
			if of, ok := s.X.(*ast.SelectorExpr); ok {
				if service, ok := services.FieldByName(of.Sel.Name); ok {
					if _, ok := service.Type.MethodByName(s.Sel.Name); ok {
						method[of] = true
						p := "/codefoundry.v1." + strings.TrimSuffix(service.Type.Name(), "Client") + "/" + s.Sel.Name
						out.procedures[p] = append(out.procedures[p], at(s))
					}
				}
			}
			if _, ok := services.FieldByName(s.Sel.Name); ok && !method[s] && clients[lastName(s.X)] {
				out.bare = append(out.bare, at(s))
			}
			return true
		})
	}
	return out, nil
}

// clientNames are the names that files give to a *client.Client: of a parameter, a field, a
// variable, and what is assigned from a function that returns one.
func clientNames(files []*ast.File) map[string]bool {
	isClient := func(e ast.Expr) bool {
		p, ok := e.(*ast.StarExpr)
		return ok && lastName(p.X) == "Client"
	}
	names, makers := map[string]bool{}, map[string]bool{}
	for _, f := range files {
		ast.Inspect(f, func(n ast.Node) bool {
			switch n := n.(type) {
			case *ast.FuncDecl:
				if r := n.Type.Results; r != nil && isClient(r.List[0].Type) {
					makers[n.Name.Name] = true
				}
			case *ast.Field:
				fn, _ := n.Type.(*ast.FuncType)
				for _, name := range n.Names {
					names[name.Name] = names[name.Name] || isClient(n.Type)
					makers[name.Name] = makers[name.Name] || fn != nil && fn.Results != nil && isClient(fn.Results.List[0].Type)
				}
			}
			return true
		})
	}
	for _, f := range files {
		ast.Inspect(f, func(n ast.Node) bool {
			if a, ok := n.(*ast.AssignStmt); ok {
				if call, ok := a.Rhs[0].(*ast.CallExpr); ok && (makers[lastName(call.Fun)] || strings.HasPrefix(lastName(call.Fun), "New") && isClientPackage(call.Fun)) {
					names[lastName(a.Lhs[0])] = true
				}
			}
			return true
		})
	}
	return names
}

// isClientPackage reports whether fun is a function of internal/client.
func isClientPackage(fun ast.Expr) bool {
	s, ok := fun.(*ast.SelectorExpr)
	return ok && lastName(s.X) == "client"
}

// lastName is the name that e ends with: c of c, conn of cl.conn.
func lastName(e ast.Expr) string {
	switch e := e.(type) {
	case *ast.Ident:
		return e.Name
	case *ast.SelectorExpr:
		return e.Sel.Name
	}
	return ""
}
