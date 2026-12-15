package pageapi

import (
	"fmt"
	"reflect"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"
)

// TestDeclarations holds every operation to what the host and the generator can do with it.
func TestDeclarations(t *testing.T) {
	if len(duplicates) > 0 {
		t.Errorf("declared twice: %q", duplicates)
	}
	spelling := regexp.MustCompile(`^[a-z]+(\.[a-z-]+)+$`)
	for _, op := range Operations() {
		t.Run(op.Name, func(t *testing.T) {
			if !spelling.MatchString(op.Name) {
				t.Error("the name is not words separated by dots")
			}
			if !strings.HasSuffix(op.Doc, ".") || strings.ContainsAny(op.Doc, "\n*") {
				t.Errorf("doc %q is not one line of sentences", op.Doc)
			}
			if op.Watch && op.Kind != Read {
				t.Error("only a read can be watched")
			}
			if op.args.Kind() != reflect.Struct {
				t.Fatalf("arguments are a %s", op.args)
			}
			if err := checkArgs(op); err != nil {
				t.Error(err)
			}
			if err := checkType(op.result, op.Name, nil); err != nil {
				t.Error(err)
			}
			if op.Kind == Read && op.result == reflect.TypeFor[None]() {
				t.Error("a read without a result")
			}
		})
	}
}

func checkArgs(op Operation) error {
	seen := map[string]bool{}
	for _, f := range op.OutsideArgs() {
		if f.Name == "" || seen[f.Name] {
			return fmt.Errorf("argument %q has no name or is there twice", f.Name)
		}
		seen[f.Name] = true
		if f.Text {
			return fmt.Errorf("%s: an argument is a plain value, not a number in a string", f.Name)
		}
		switch f.Type.Kind() {
		case reflect.Bool, reflect.Int, reflect.Int32:
		case reflect.String:
			if err := checkEnum(f.Type, f.Name); err != nil {
				return err
			}
		default:
			return fmt.Errorf("%s: an argument is a string, a number or a bool, not a %s", f.Name, f.Type)
		}
	}
	return nil
}

func checkEnum(t reflect.Type, at string) error {
	if t == reflect.TypeFor[string]() {
		return nil
	}
	values := Values(t)
	if len(values) == 0 || slices.Contains(values, "") || len(slices.Compact(slices.Sorted(slices.Values(values)))) != len(values) {
		return fmt.Errorf("%s: %s lists the values %q", at, t, values)
	}
	return nil
}

// checkType refuses a result the generated types could not describe.
func checkType(t reflect.Type, at string, above []reflect.Type) error {
	if slices.Contains(above, t) {
		return nil
	}
	above = append(above, t)
	switch t.Kind() {
	case reflect.Bool, reflect.Int, reflect.Int32:
		return nil
	case reflect.Int64:
		return fmt.Errorf("%s: an int64 loses digits in a page; give it the json option string", at)
	case reflect.String:
		return checkEnum(t, at)
	case reflect.Pointer:
		return checkType(t.Elem(), at, above)
	case reflect.Slice:
		if t.Elem().Kind() == reflect.Uint8 {
			return nil
		}
		return checkType(t.Elem(), at+"[]", above)
	case reflect.Struct:
		seen := map[string]bool{}
		for _, f := range Fields(t) {
			name := at + "." + f.Name
			if f.Name == "" || seen[f.Name] {
				return fmt.Errorf("%s has no name or is there twice", name)
			}
			seen[f.Name] = true
			if f.Text {
				if f.Type.Kind() != reflect.Int64 {
					return fmt.Errorf("%s: only an int64 is written as a string", name)
				}
				continue
			}
			if f.Type == reflect.TypeFor[time.Time]() {
				if !f.Optional {
					return fmt.Errorf("%s: a time is left out when there is none; give it omitzero", name)
				}
				continue
			}
			if err := checkType(f.Type, name, above); err != nil {
				return err
			}
		}
		return nil
	}
	return fmt.Errorf("%s is a %s", at, t)
}

// TestCheckType: the checks above refuse what they are for.
func TestCheckType(t *testing.T) {
	type named string
	for name, typ := range map[string]reflect.Type{
		"a map":             reflect.TypeFor[map[string]string](),
		"anything":          reflect.TypeFor[struct{ A any }](),
		"an untagged field": reflect.TypeFor[struct{ A string }](),
		"a field twice": reflect.TypeFor[struct {
			PullRequestTarget
			Again string `json:"repo"`
		}](),
		"an int64": reflect.TypeFor[struct {
			N int64 `json:"n"`
		}](),
		"a required time": reflect.TypeFor[struct {
			At time.Time `json:"at"`
		}](),
		"a string type without its values": reflect.TypeFor[struct {
			S named `json:"s"`
		}](),
	} {
		if checkType(typ, "result", nil) == nil {
			t.Errorf("%s is accepted", name)
		}
	}
	if err := checkType(reflect.TypeFor[struct {
		N int64 `json:"n,string"`
	}](), "result", nil); err != nil {
		t.Error(err)
	}
}

func TestLookup(t *testing.T) {
	names := make([]string, 0, len(Operations()))
	for _, op := range Operations() {
		names = append(names, op.Name)
	}
	if !slices.IsSorted(names) || !slices.Contains(names, "pr.merge") {
		t.Errorf("operations %q", names)
	}
	if op, ok := Lookup("pr.branch"); !ok || op != PRBranch.Operation || !op.Watch {
		t.Errorf("pr.branch is %+v, %v", op, ok)
	}
	if _, ok := Lookup("plugin.enable"); ok {
		t.Error("plugin management is open to pages")
	}
	get, _ := Lookup("thread.get")
	if got := Names(get.OutsideArgs()); len(get.Args()) != 0 || !slices.Equal(got, []string{"id"}) {
		t.Errorf("thread.get takes %q outside a plugin, %v in one", got, get.Args())
	}
	merge, _ := Lookup("pr.merge")
	if got := Names(merge.Args()); !slices.Equal(got, []string{"repo", "number", "method", "headSha", "deleteBranch"}) {
		t.Errorf("pr.merge takes %q", got)
	}
}
