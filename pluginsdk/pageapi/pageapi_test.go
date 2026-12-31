package pageapi

import (
	"fmt"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"
)

// TestDeclarations holds every operation to what the host and the generator can do with it.
// What it is called is cmd/contractlint's.
func TestDeclarations(t *testing.T) {
	if len(duplicates) > 0 {
		t.Errorf("declared twice: %q", duplicates)
	}
	for _, op := range Operations() {
		t.Run(op.Name, func(t *testing.T) {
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
			for _, name := range op.Changes() {
				if read, ok := Lookup(name); !ok || !read.Watch {
					t.Errorf("changes %q, which is no read that a page can watch", name)
				}
			}
		})
	}
}

func checkArgs(op Operation) error {
	var threads []Field
	for _, f := range Fields(op.args) {
		if f.Type == reflect.TypeFor[Thread]() {
			threads = append(threads, f)
		}
	}
	switch {
	case op.Needs == LinkedThread:
		if len(threads) != 1 || threads[0].Optional || threads[0].Name != "thread" {
			return fmt.Errorf("an operation on a thread embeds OnThread, not %+v", threads)
		}
	case len(threads) > 1:
		return fmt.Errorf("more than one thread: %+v", threads)
	}
	seen := map[string]bool{}
	for _, f := range op.OutsideArgs() {
		if f.Name == "" || seen[f.Name] {
			return fmt.Errorf("argument %q has no name or is there twice", f.Name)
		}
		seen[f.Name] = true
		if f.Type == reflect.TypeFor[Thread]() {
			continue
		}
		if err := checkArg(f, true); err != nil {
			return err
		}
	}
	return nil
}

// checkArg allows a plain value, and at the top a list of strings or an object of plain
// values. An object that may be left out is a pointer, so that the provider can tell, and
// so is an optional number, bool or text whose zero means something else than none ("" takes
// an artifact's description away).
func checkArg(f Field, top bool) error {
	if f.Name == "" {
		return fmt.Errorf("an argument of the type %s has no name", f.Type)
	}
	// A text may be one that can be left out, whose "" is a value (file.write's).
	text := f.Type == reflect.TypeFor[string]() || f.Type == reflect.TypeFor[*string]()
	if f.Max < 0 || f.Max > 0 && (!top || !text) {
		return fmt.Errorf("%s: only a text that is an argument itself has a max", f.Name)
	}
	t := f.Type
	if t.Kind() == reflect.Pointer && f.Optional {
		t = t.Elem()
	} else if t.Kind() == reflect.Struct && f.Optional {
		return fmt.Errorf("%s: an object that may be left out is a pointer", f.Name)
	}
	if k := t.Kind(); f.Min != nil && k != reflect.Int && k != reflect.Int32 {
		return fmt.Errorf("%s: only a number has a min", f.Name)
	}
	switch k := t.Kind(); {
	case k == reflect.Bool || k == reflect.Int || k == reflect.Int32:
		return nil
	case k == reflect.String:
		return checkEnum(t, f.Name)
	case top && k == reflect.Slice && t.Elem().Kind() == reflect.String:
		return checkEnum(t.Elem(), f.Name)
	case top && k == reflect.Slice && t.Elem().Kind() == reflect.Struct && t.Elem().Name() != "":
		// A list of objects, which a command takes as its JSON (dialog.show's buttons).
		for _, member := range Fields(t.Elem()) {
			if err := checkArg(member, false); err != nil {
				return fmt.Errorf("%s: %w", f.Name, err)
			}
		}
		return nil
	case top && k == reflect.Struct && t.Name() != "":
		for _, member := range Fields(t) {
			if err := checkArg(member, false); err != nil {
				return fmt.Errorf("%s: %w", f.Name, err)
			}
		}
		return nil
	}
	return fmt.Errorf("%s: an argument is a string, a whole number, a bool, a list of strings, an object of those or a list of such objects, not a %s", f.Name, f.Type)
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
	case reflect.Bool, reflect.Int, reflect.Int32, reflect.Float64:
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
		for i := range t.NumField() {
			if f := t.Field(i); !f.IsExported() {
				return fmt.Errorf("%s.%s is not exported, so the host cannot write it", at, f.Name)
			}
		}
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

// TestThreadArguments: the host's checks of a thread among the arguments, and what a page
// sees of it.
func TestThreadArguments(t *testing.T) {
	type must struct {
		Note string `json:"note"`
		OnThread
	}
	type may struct {
		Number int32  `json:"number,omitempty"`
		Thread Thread `json:"thread,omitempty"`
	}
	for _, tc := range []struct {
		op           Operation
		ok           bool
		args, others []string
	}{
		{NewRead[must, None]("test", LinkedThread).Operation, true, []string{"note"}, []string{"note", "thread"}},
		{NewRead[may, None]("test", AnyPage).Operation, true, []string{"number"}, []string{"number"}},
		{NewRead[None, None]("test", LinkedThread).Operation, false, nil, nil},
		{NewRead[may, None]("test", LinkedThread).Operation, false, nil, nil},
		{NewRead[must, None]("test", AnyPage).Operation, true, []string{"note", "thread"}, []string{"note", "thread"}},
	} {
		if err := checkArgs(tc.op); (err == nil) != tc.ok {
			t.Errorf("%s with %q: %v", tc.op.args, tc.op.Needs, err)
		}
		if tc.ok && (!slices.Equal(Names(tc.op.Args()), tc.args) || !slices.Equal(Names(tc.op.OutsideArgs()), tc.others)) {
			t.Errorf("%s: a plugin gives %v, another page %v", tc.op.args, tc.op.Args(), tc.op.OutsideArgs())
		}
	}
	args := must{Note: "n"}
	*ThreadOf(&args) = "s-1"
	if args.Thread != "s-1" || ThreadOf(&None{}) != nil || ThreadOf(&PRListArgs{}) != nil {
		t.Errorf("%+v", args)
	}
	if _, ok := Lookup("test"); ok {
		t.Error("a test's operation is declared")
	}
}

// TestCheckArg: what an argument can be.
func TestCheckArg(t *testing.T) {
	type side struct {
		Kind string `json:"kind"`
		Ref  string `json:"ref,omitempty"`
	}
	type nested struct {
		Side side `json:"side"`
	}
	for name, tc := range map[string]struct {
		typ reflect.Type
		ok  bool
	}{
		"plain": {reflect.TypeFor[struct {
			A string `json:"a"`
			N int32  `json:"n,omitempty"`
			B bool   `json:"b,omitempty"`
		}](), true},
		"a list and objects": {reflect.TypeFor[struct {
			Paths []string `json:"paths,omitempty"`
			Must  side     `json:"must"`
			May   *side    `json:"may,omitempty"`
		}](), true},
		"a list of numbers": {reflect.TypeFor[struct {
			N []int `json:"n"`
		}](), false},
		"an object in an object": {reflect.TypeFor[struct {
			N nested `json:"n"`
		}](), false},
		"an optional object that is no pointer": {reflect.TypeFor[struct {
			S side `json:"s,omitzero"`
		}](), false},
		"a required pointer": {reflect.TypeFor[struct {
			S *side `json:"s"`
		}](), false},
	} {
		if err := checkArgs(Operation{args: tc.typ}); (err == nil) != tc.ok {
			t.Errorf("%s: %v", name, err)
		}
	}
}

// TestLimits: the limits of a value are read from its tags, and the room that a call's
// arguments may take follows from them.
func TestLimits(t *testing.T) {
	zero, one := int32(0), int32(1)
	op := NewAction[struct {
		N    int32  `json:"n" min:"0"`
		M    *int32 `json:"m,omitempty" min:"1"`
		Any  int32  `json:"any"`
		Text string `json:"text" max:"100"`
		Rest string `json:"rest,omitempty"`
	}, None]("test", AnyPage)
	if err := checkArgs(op.Operation); err != nil {
		t.Fatal(err)
	}
	for i, want := range []Field{{Min: &zero}, {Min: &one}, {}, {Max: 100}, {}} {
		if got := op.Args()[i]; !reflect.DeepEqual(got.Min, want.Min) || got.Max != want.Max {
			t.Errorf("%s: min %v max %d", got.Name, got.Min, got.Max)
		}
	}
	if got := op.ArgsLimit(); got != SharedArgs+600 {
		t.Errorf("the arguments take %d bytes", got)
	}
	if close, _ := Lookup("pr.close"); close.ArgsLimit() != SharedArgs {
		t.Errorf("pr.close takes %d bytes", close.ArgsLimit())
	}
	// A file's contents take what such a call carries, whatever JSON makes of them.
	for _, op := range []Operation{FileWrite.Operation, FileEdit.Operation} {
		if op.ArgsLimit() != CarriedArgs || op.SentLimit() != CarriedArgs || slices.ContainsFunc(op.Args(), func(f Field) bool { return f.Max > 0 }) {
			t.Errorf("%s takes %d bytes, sent %d", op.Name, op.ArgsLimit(), op.SentLimit())
		}
	}
	// A page's bridge carries no more than SentArgs of any other call.
	for _, op := range Operations() {
		if op.SentLimit() == 0 && op.ArgsLimit() > SentArgs {
			t.Errorf("%s takes %d bytes, more than a call carries", op.Name, op.ArgsLimit())
		}
	}
	type inner struct {
		Text string `json:"text" max:"5"`
	}
	for name, typ := range map[string]reflect.Type{
		"a min of a text": reflect.TypeFor[struct {
			A string `json:"a" min:"1"`
		}](),
		"a max of a number": reflect.TypeFor[struct {
			N int32 `json:"n" max:"5"`
		}](),
		"a max in an object": reflect.TypeFor[struct {
			In inner `json:"in"`
		}](),
	} {
		if checkArgs(Operation{args: typ}) == nil {
			t.Errorf("%s is accepted", name)
		}
	}
}

// TestTags: a limit that is no number would be none.
func TestTags(t *testing.T) {
	var walk func(reflect.Type, string)
	walk = func(t2 reflect.Type, at string) {
		for t2.Kind() == reflect.Pointer || t2.Kind() == reflect.Slice {
			t2 = t2.Elem()
		}
		if t2.Kind() != reflect.Struct || t2 == reflect.TypeFor[time.Time]() || strings.Count(at, ".") > 8 {
			return
		}
		for i := range t2.NumField() {
			f := t2.Field(i)
			for _, tag := range []string{"min", "max"} {
				if v, ok := f.Tag.Lookup(tag); ok {
					if _, err := strconv.ParseInt(v, 10, 32); err != nil {
						t.Errorf("%s.%s: %s is %q", at, f.Name, tag, v)
					}
				}
			}
			walk(f.Type, at+"."+f.Name)
		}
	}
	for _, op := range Operations() {
		walk(op.args, op.Name)
		walk(op.result, op.Name)
	}
}

// TestOptionalValues: an argument is a pointer where zero and nothing differ.
func TestOptionalValues(t *testing.T) {
	for typ, ok := range map[reflect.Type]bool{
		reflect.TypeFor[struct {
			B *bool `json:"b,omitempty"`
		}](): true,
		reflect.TypeFor[struct {
			N *int32 `json:"n,omitempty"`
		}](): true,
		reflect.TypeFor[struct {
			N *int32 `json:"n"`
		}](): false,
		reflect.TypeFor[struct {
			S *string `json:"s,omitempty"`
		}](): true,
	} {
		if err := checkArgs(Operation{args: typ}); (err == nil) != ok {
			t.Errorf("%s: %v", typ, err)
		}
	}
}

// TestCheckType: the checks above refuse what they are for.
func TestCheckType(t *testing.T) {
	type named string
	type hidden struct {
		A string `json:"a"`
	}
	for name, typ := range map[string]reflect.Type{
		"a map":             reflect.TypeFor[map[string]string](),
		"anything":          reflect.TypeFor[struct{ A any }](),
		"an untagged field": reflect.TypeFor[struct{ A string }](),
		"a field twice": reflect.TypeFor[struct {
			PullRequestTarget
			Again string `json:"repo"`
		}](),
		"an embedded type of the package": reflect.TypeFor[struct{ hidden }](),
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
	if op, ok := Lookup("pr.list"); !ok || op != PRList.Operation || !op.Watch {
		t.Errorf("pr.list is %+v, %v", op, ok)
	}
	if _, ok := Lookup("plugin.new"); ok {
		t.Error("a new plugin can be started from a page")
	}
	archive, _ := Lookup("thread.archive")
	if got := Names(archive.OutsideArgs()); !slices.Equal(Names(archive.Args()), []string{"archived"}) || !slices.Equal(got, []string{"archived", "thread"}) {
		t.Errorf("thread.archive takes %q outside a plugin, %v in one", got, archive.Args())
	}
	merge, _ := Lookup("pr.merge")
	if got := Names(merge.Args()); !slices.Equal(got, []string{"repo", "number", "method", "head", "deleteBranch"}) {
		t.Errorf("pr.merge takes %q", got)
	}
}
