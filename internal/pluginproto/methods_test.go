package pluginproto

import (
	"encoding/json"
	"errors"
	"go/ast"
	"go/parser"
	"go/token"
	"path/filepath"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/pluginsdk/unstable/hostkit"
)

// TestMethodsDeclared holds Methods to the Method constants of hostkit: a method without its types
// in the table is one whose names nobody checks.
func TestMethodsDeclared(t *testing.T) {
	files, err := filepath.Glob("../../pluginsdk/unstable/hostkit/*.go")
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

// TestCheckParams holds CheckParams to every method: what its type has passes, and a member
// that no field names is refused, at the top and in each object inside.
func TestCheckParams(t *testing.T) {
	refused := func(t *testing.T, method, params, member string) {
		t.Helper()
		err := CheckParams(method, json.RawMessage(params))
		var rpc *hostkit.Error
		if !errors.As(err, &rpc) || rpc.Code != hostkit.CodeInvalidParams || !strings.Contains(rpc.Message, member) {
			t.Errorf("%s %s: %v", method, params, err)
		}
	}
	for _, m := range Methods() {
		t.Run(m.Name, func(t *testing.T) {
			for _, params := range []string{"", "null", " {} "} {
				if err := CheckParams(m.Name, json.RawMessage(params)); err != nil {
					t.Errorf("%q: %v", params, err)
				}
			}
			given := []byte("{}")
			if m.Params != nil {
				var err error
				if given, err = json.Marshal(reflect.New(m.Params).Interface()); err != nil {
					t.Fatal(err)
				}
			}
			if err := CheckParams(m.Name, given); err != nil {
				t.Errorf("its own params %s: %v", given, err)
			}
			refused(t, m.Name, `{"surplus":1}`, `"surplus"`)
			if m.Params == nil {
				return
			}
			for _, f := range reflect.VisibleFields(m.Params) {
				name, _, _ := strings.Cut(f.Tag.Get("json"), ",")
				if !f.IsExported() || name == "" || name == "-" {
					continue
				}
				inner, list := f.Type, false
				for inner.Kind() == reflect.Pointer || inner.Kind() == reflect.Slice {
					list = list || inner.Kind() == reflect.Slice
					inner = inner.Elem()
				}
				if inner.Kind() != reflect.Struct || inner == reflect.TypeFor[time.Time]() {
					continue
				}
				member := `{"surplus":1}`
				if list {
					member = "[" + member + "]"
				}
				refused(t, m.Name, `{"`+name+`":`+member+`}`, `"surplus"`)
			}
		})
	}
	refused(t, hostkit.MethodContextSet, `{"key":"phase","threadId":"t-1"}`, `"threadId"`)
	refused(t, hostkit.MethodThreadCreate, `{"name":"Fix","projectId":"p-1"}`, `"projectId"`)
	refused(t, hostkit.MethodLog, `{"level":"info","msg":"hi","message":"hi"}`, `"message"`)
	refused(t, hostkit.MethodThreadCreate, `{"name":7}`, "name")
	var rpc *hostkit.Error
	if err := CheckParams("thread/make", nil); !errors.As(err, &rpc) || rpc.Code != hostkit.CodeMethodNotFound {
		t.Errorf("an unknown method: %v", err)
	}
}
