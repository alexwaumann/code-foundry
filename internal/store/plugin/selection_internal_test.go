package plugin

import (
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// picked is a result with every kind of member that a declared one may have.
type picked struct {
	pickedName
	Title  string       `json:"title"`
	Body   string       `json:"body,omitempty"`
	At     time.Time    `json:"at,omitzero"`
	Size   int64        `json:"size,string"`
	Bytes  []byte       `json:"bytes"`
	Labels []string     `json:"labels"`
	Checks *pickedCheck `json:"checks,omitempty"`
	Maybe  *pickedCheck `json:"maybe"`
	Rows   []pickedRow  `json:"rows"`
}

type pickedName struct {
	ID string `json:"id"`
}

type pickedCheck struct {
	State string `json:"state"`
	Total int32  `json:"total,omitempty"`
}

type pickedRow struct {
	pickedName
	Checks *pickedCheck `json:"checks,omitempty"`
	Rows   []pickedRow  `json:"rows,omitempty"` // a type may contain itself
}

var pick = pageapi.NewRead[pageapi.None, picked]("test.pick", pageapi.AnyPage).Operation

func TestSelection(t *testing.T) {
	value := picked{
		pickedName: pickedName{ID: "p"}, Title: `a "quoted\" }] title`, Body: "one, {two}: [three]\\",
		At: time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC), Size: 7, Bytes: []byte("bytes"), Labels: []string{"x", "y"},
		Checks: &pickedCheck{State: "ok", Total: 3},
		Rows: []pickedRow{
			{pickedName: pickedName{ID: "1"}, Checks: &pickedCheck{State: "bad"}, Rows: []pickedRow{{pickedName: pickedName{ID: "1.1"}}}},
			{pickedName: pickedName{ID: "2"}},
		},
	}
	for name, tc := range map[string]struct {
		value picked
		paths []string
		want  string
	}{
		"plain members, in the value's order": {value, []string{"size", "title", "id"}, `{"id":"p","title":"a \"quoted\\\" }] title","size":"7"}`},
		"a member after a text of brackets":   {value, []string{"at"}, `{"at":"2026-01-02T03:04:05Z"}`},
		"lists and bytes are whole":           {value, []string{"labels", "bytes"}, `{"bytes":"Ynl0ZXM=","labels":["x","y"]}`},
		"an object is whole":                  {value, []string{"checks"}, `{"checks":{"state":"ok","total":3}}`},
		"a member of an object":               {value, []string{"checks.total"}, `{"checks":{"total":3}}`},
		"an object wins over its members":     {value, []string{"checks.state", "checks", "checks.total"}, `{"checks":{"state":"ok","total":3}}`},
		"a member of each row":                {value, []string{"rows.id"}, `{"rows":[{"id":"1"},{"id":"2"}]}`},
		"one that some rows do not have":      {value, []string{"rows.checks.state"}, `{"rows":[{"checks":{"state":"bad"}},{}]}`},
		"rows in rows":                        {value, []string{"rows.rows.id", "rows.id"}, `{"rows":[{"id":"1","rows":[{"id":"1.1"}]},{"id":"2"}]}`},
		"null stays null":                     {value, []string{"maybe.state"}, `{"maybe":null}`},
		"what is not there is left out":       {picked{}, []string{"body", "at", "checks.state", "title"}, `{"title":""}`},
		"an empty list stays one":             {picked{}, []string{"rows.id", "labels"}, `{"labels":[],"rows":[]}`},
	} {
		t.Run(name, func(t *testing.T) {
			s, err := selectionOf(pick, tc.paths)
			if err != nil {
				t.Fatal(err)
			}
			whole, err := EncodeResult(tc.value, "test")
			if err != nil {
				t.Fatal(err)
			}
			if got := s.of(ResourceSnapshot{Data: whole}); got.Err != nil || string(got.Data) != tc.want {
				t.Errorf("selected %s %v\nwant %s", got.Data, got.Err, tc.want)
			}
		})
	}
}

// The same fields are one selection, however they are asked for.
func TestSelectionKey(t *testing.T) {
	for _, tc := range []struct {
		paths []string
		want  string
	}{
		{nil, ""},
		{[]string{"title", "id"}, "id,title"},
		{[]string{"id", "title", "id"}, "id,title"},
		{[]string{"checks", "checks.state"}, "checks"},
		{[]string{"checks.state", "checks"}, "checks"},
		{[]string{"rows.checks.total", "rows.id", "rows.checks.state"}, "rows.checks.state,rows.checks.total,rows.id"},
	} {
		if s, err := selectionOf(pick, tc.paths); err != nil || s.key != tc.want {
			t.Errorf("%q is %q %v, want %q", tc.paths, s.key, err, tc.want)
		}
	}
}

func TestSelectionRefused(t *testing.T) {
	for _, path := range []string{
		"", ".", "title.", ".title", "Title", " title", "nope", "checks.nope", "title.length", "labels.0", "labels.length",
		"bytes.length", "at.Year", "size.x", "rows.0.id", "rows[0].id", "rows.*", "pickedName", "pickedName.id",
	} {
		for _, paths := range [][]string{{path}, {"title", "checks", path}} {
			_, err := selectionOf(pick, paths)
			if want := fmt.Sprintf("test.pick has no field %q to select", path); err == nil || ReadErrorCode(err) != pageapi.Invalid || PageErrorText(err) != want {
				t.Errorf("%q: %v", paths, err)
			}
		}
	}
	// One that an earlier version had is told where it is now, if what was asked for is there.
	for path, want := range map[string]string{
		"detail.pullRequest.title":   `pr.detail has no field "detail.pullRequest.title" any more: select "detail.summary.title"`,
		"detail.pullRequest.headSha": `pr.detail has no field "detail.pullRequest.headSha" any more: select "detail.commit.headSha"`,
		"detail.checks.name":         `pr.detail has no field "detail.checks.name" any more: select "detail.commit.checkRuns.name"`,
		"detail.pullRequest":         `pr.detail has no field "detail.pullRequest" any more: select "detail.summary" and "detail.commit"`,
		"detail.pullRequest.nope":    `pr.detail has no field "detail.pullRequest.nope" to select`,
	} {
		if _, err := selectionOf(pageapi.PRDetail.Operation, []string{"detail.body", path}); ReadErrorCode(err) != pageapi.Invalid || PageErrorText(err) != want {
			t.Errorf("%v, want %s", err, want)
		}
	}
	deep := strings.Repeat("rows.", maxSelectedPath/5) + "id"
	if _, err := selectionOf(pick, slices.Repeat([]string{"id"}, maxSelected)); err != nil {
		t.Error(err)
	}
	for want, paths := range map[string][]string{
		"select takes at most 512 fields":            slices.Repeat([]string{"id"}, maxSelected+1),
		"a path of select is at most 256 characters": {deep},
	} {
		if _, err := selectionOf(pick, paths); ReadErrorCode(err) != pageapi.Invalid || PageErrorText(err) != want {
			t.Errorf("%v, want %s", err, want)
		}
	}
}

// The limit is about what goes to a page. The rest of a value may be too large for that.
func TestSelectionLimit(t *testing.T) {
	large := ResourceSnapshot{Data: json.RawMessage(`{"id":"p","title":"` + strings.Repeat("x", MaxReadBytes) + `"}`)}
	for path, want := range map[string]string{"": "resource exceeds 2 MiB", "title": "resource exceeds 2 MiB", "id": ""} {
		s, err := selectionOf(pick, strings.Fields(path))
		if err != nil {
			t.Fatal(err)
		}
		got := s.of(large)
		if want == "" && (got.Err != nil || string(got.Data) != `{"id":"p"}`) ||
			want != "" && (got.Err == nil || got.Data != nil || ReadErrorCode(got.Err) != pageapi.TooLarge || PageErrorText(got.Err) != want) {
			t.Errorf("%q of a large value: %d bytes, %v", path, len(got.Data), got.Err)
		}
	}
	if got := resourceResult(make([]byte, maxHeldBytes+1), nil); ReadErrorCode(got.Err) != pageapi.TooLarge || PageErrorText(got.Err) != "resource exceeds 16 MiB" {
		t.Errorf("a value that is too large to hold: %v", got.Err)
	}
	if got := resourceResult(nil, errors.New("offline")); got.Err == nil {
		t.Error("a failed read is a value")
	}
}

// Every field of every declared read can be selected, and gives what taking it out of the
// decoded value would.
func TestSelectEveryDeclaredField(t *testing.T) {
	for _, op := range pageapi.Operations() {
		if op.Kind != pageapi.Read {
			continue
		}
		v := reflect.New(op.Result()).Elem()
		fillValue(v, 0)
		whole, err := EncodeResult(v.Interface(), op.Name)
		if err != nil {
			t.Fatal(err)
		}
		paths := declaredPaths(op.Result(), "", 0)
		if _, err := selectionOf(op, paths); err != nil || len(paths) == 0 {
			t.Errorf("all %d fields of %s: %v", len(paths), op.Name, err)
		}
		for i, path := range paths {
			// One alone, and one with another far from it.
			for _, paths := range [][]string{{path}, {path, paths[(i+len(paths)/2)%len(paths)]}} {
				s, err := selectionOf(op, paths)
				if err != nil {
					t.Error(err)
					continue
				}
				var decoded any
				if err := json.Unmarshal(whole, &decoded); err != nil {
					t.Fatal(err)
				}
				want, _ := json.Marshal(taken(decoded, s.fields))
				got := s.of(ResourceSnapshot{Data: whole})
				var said any
				if got.Err != nil || json.Unmarshal(got.Data, &said) != nil {
					t.Fatalf("%s %q: %s %v", op.Name, paths, got.Data, got.Err)
				}
				if have, _ := json.Marshal(said); string(have) != string(want) {
					t.Fatalf("%s %q gives %s\nwant %s", op.Name, paths, have, want)
				}
				if len(got.Data) < 8 {
					t.Errorf("%s %q gives nothing: %s", op.Name, paths, got.Data)
				}
			}
		}
	}
}

// taken is the slow way to a selection.
func taken(v any, keep selected) any {
	switch v := v.(type) {
	case []any:
		if keep != nil {
			for i := range v {
				v[i] = taken(v[i], keep)
			}
		}
	case map[string]any:
		for name := range v {
			if below, ok := keep[name]; ok {
				v[name] = taken(v[name], below)
			} else if keep != nil {
				delete(v, name)
			}
		}
	}
	return v
}

func declaredPaths(t reflect.Type, above string, depth int) (out []string) {
	for t.Kind() == reflect.Pointer || t.Kind() == reflect.Slice {
		t = t.Elem()
	}
	if t.Kind() != reflect.Struct || t == reflect.TypeFor[time.Time]() || depth > 5 {
		return nil
	}
	for _, f := range pageapi.Fields(t) {
		out = append(append(out, above+f.Name), declaredPaths(f.Type, above+f.Name+".", depth+1)...)
	}
	return out
}

// fillValue gives v and all in it a value, and lists two elements.
func fillValue(v reflect.Value, depth int) {
	switch t := v.Type(); {
	case t == reflect.TypeFor[time.Time]():
		v.Set(reflect.ValueOf(time.Unix(1, 0)))
	case pageapi.Values(t) != nil:
		v.SetString(pageapi.Values(t)[0])
	case t.Kind() == reflect.String:
		v.SetString(`"a\`)
	case t.Kind() == reflect.Bool:
		v.SetBool(true)
	case v.CanInt():
		v.SetInt(7)
	case v.CanFloat():
		v.SetFloat(1.5)
	case t.Kind() == reflect.Pointer && depth < 12:
		v.Set(reflect.New(t.Elem()))
		fillValue(v.Elem(), depth+1)
	case t.Kind() == reflect.Slice && t.Elem().Kind() == reflect.Uint8:
		v.SetBytes([]byte("bytes"))
	case t.Kind() == reflect.Slice && depth < 12:
		v.Set(reflect.MakeSlice(t, 2, 2))
		fillValue(v.Index(0), depth+1)
		fillValue(v.Index(1), depth+1)
	case t.Kind() == reflect.Struct:
		for i := range v.NumField() {
			fillValue(v.Field(i), depth+1)
		}
	}
}

// What is no JSON of the host's is an error and nothing worse.
func TestProjectorStops(t *testing.T) {
	const whole = `{"id":"p","title":"a\\\"b","labels":["x",{"y":[1]}],"checks":{"state":"ok","total":3},"rows":[{"id":"1"},{"id":"2"}]}`
	s, err := selectionOf(pick, []string{"rows.id", "checks.total", "title"})
	if err != nil {
		t.Fatal(err)
	}
	for n := range whole {
		if got := s.of(ResourceSnapshot{Data: json.RawMessage(whole[:n])}); got.Err == nil || got.Data != nil {
			t.Errorf("%s gives %s", whole[:n], got.Data)
		}
	}
	for _, text := range []string{whole + "}", whole + "1", `{"title"}`, `{"title":}`, `{title:1}`, `{"title":1 "id":2}`, `{"rows":[{}{}]}`, `{"rows":[{}`, `]`, `"`} {
		if got := s.of(ResourceSnapshot{Data: json.RawMessage(text)}); got.Err == nil {
			t.Errorf("%s gives %s", text, got.Data)
		}
	}
	if got := s.of(ResourceSnapshot{Data: json.RawMessage(whole)}); got.Err != nil {
		t.Error(got.Err)
	}
}
