package publicrecord

import (
	"bytes"
	"encoding/json"
	"math"
	"reflect"
	"slices"
	"strings"
	"time"

	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// Encode writes a value of a declared result type as a page reads it and a command prints it
// with --json, the same way for both. The compiler has checked the fields. What it cannot check
// is seen to here: a list that is nil is an empty one, an enum with another value than the
// declared ones, a number under its min and one that is none are an error, and a time is
// spelled as protojson does, but in the offset it is in: a time is an instant, and the offset is
// not part of the contract (Ember writes the user's, since it works in the user's days). A type
// with its own MarshalJSON writes itself. An error names the value by what.
func Encode(result any, what string) (json.RawMessage, error) {
	var w resultWriter
	if err := w.value(reflect.ValueOf(result), what); err != nil {
		return nil, err
	}
	return w.Bytes(), nil
}

// emptyIsSaid is what the doc of a text says if "" is a value of it, as of what somebody wrote. In
// any other text it stands for "not set", which is left out.
const emptyIsSaid = `can be ""`

// RefuseUnset has Encode refuse a text that is "" where its doc does not say it can be. The tests
// that read the records of a whole daemon set it: a page is never to read "" as "not set", but a
// field forgotten here is no reason to refuse the user's page the rest of the record.
var RefuseUnset bool

var marshaler = reflect.TypeFor[json.Marshaler]()

// resultWriter writes what encoding/json would, but for the differences Encode names.
type resultWriter struct{ bytes.Buffer }

func (w *resultWriter) value(v reflect.Value, at string) error {
	t := v.Type()
	switch {
	case t == reflect.TypeFor[time.Time]():
		return w.plain(wireTime(v.Interface().(time.Time)))
	case t.Implements(marshaler):
		return w.plain(v.Interface())
	case t.Kind() == reflect.String:
		if values := pageapi.Values(t); values != nil && !slices.Contains(values, v.String()) {
			return pageapi.Errorf(pageapi.Failed, "%s is %q, not one of %q", at, v.String(), values)
		}
	case t.Kind() == reflect.Float64 && (math.IsNaN(v.Float()) || math.IsInf(v.Float(), 0)):
		return pageapi.Errorf(pageapi.Failed, "%s is %v, which JSON has no number for", at, v.Float())
	case t.Kind() == reflect.Pointer && !v.IsNil():
		return w.value(v.Elem(), at)
	case t.Kind() == reflect.Slice && v.Len() == 0 && t.Elem().Kind() != reflect.Uint8:
		w.WriteString("[]")
		return nil
	case t.Kind() == reflect.Slice && v.IsNil():
		w.WriteString(`""`)
		return nil
	case t.Kind() == reflect.Slice && t.Elem().Kind() != reflect.Uint8:
		for i := range v.Len() {
			w.WriteByte("[,"[min(i, 1)])
			if err := w.value(v.Index(i), at+"[]"); err != nil {
				return err
			}
		}
		w.WriteByte(']')
		return nil
	case t.Kind() == reflect.Struct:
		w.WriteByte('{')
		first := true
		if err := w.members(v, at, &first); err != nil {
			return err
		}
		w.WriteByte('}')
		return nil
	}
	return w.plain(v.Interface())
}

// members writes the fields of a struct, an embedded one's among them, leaving out what
// encoding/json does: an unexported field, one tagged "-", a nil embedded pointer.
func (w *resultWriter) members(v reflect.Value, at string, first *bool) error {
	for i := range v.NumField() {
		f, member := v.Type().Field(i), v.Field(i)
		tag, tagged := f.Tag.Lookup("json")
		if tag == "-" {
			continue
		}
		if f.Anonymous && !tagged {
			if member.Kind() == reflect.Pointer {
				if member.IsNil() {
					continue
				}
				member = member.Elem()
			}
			if member.Kind() == reflect.Struct {
				if err := w.members(member, at, first); err != nil {
					return err
				}
				continue
			}
		}
		if !f.IsExported() {
			continue
		}
		name, options, _ := strings.Cut(tag, ",")
		if name == "" {
			name = f.Name
		}
		if leftOut(member, options) {
			continue
		}
		if least := pageapi.MinOf(f.Tag); least != nil && member.CanInt() && member.Int() < int64(*least) {
			return pageapi.Errorf(pageapi.Failed, "%s.%s is %d, less than %d", at, name, member.Int(), *least)
		}
		if RefuseUnset && member.Kind() == reflect.String && member.Len() == 0 && pageapi.Values(member.Type()) == nil && !strings.Contains(f.Tag.Get("doc"), emptyIsSaid) {
			return pageapi.Errorf(pageapi.Failed, `%s.%s is "": leave it out (omitempty) when there is none, or say in its doc that it %s`, at, name, emptyIsSaid)
		}
		if !*first {
			w.WriteByte(',')
		}
		*first = false
		if err := w.plain(name); err != nil {
			return err
		}
		w.WriteByte(':')
		text := strings.Contains(options, "string")
		if text {
			w.WriteByte('"')
		}
		if err := w.value(member, at+"."+name); err != nil {
			return err
		}
		if text {
			w.WriteByte('"')
		}
	}
	return nil
}

func leftOut(v reflect.Value, options string) bool {
	switch {
	case strings.Contains(options, "omitempty"):
		return v.Kind() == reflect.Slice && v.Len() == 0 || v.Kind() != reflect.Struct && v.IsZero()
	case strings.Contains(options, "omitzero"):
		return v.IsZero()
	}
	return false
}

func (w *resultWriter) plain(v any) error {
	enc := json.NewEncoder(&w.Buffer)
	enc.SetEscapeHTML(false) // a file or a patch is full of < and &
	if err := enc.Encode(v); err != nil {
		return err
	}
	w.Truncate(w.Len() - 1) // the encoder's newline
	return nil
}

// wireTime spells t as protojson does, with 0, 3, 6 or 9 digits of a second; one not in UTC
// ends with its offset instead of Z.
func wireTime(t time.Time) string {
	s := t.Format("2006-01-02T15:04:05.000000000")
	s = strings.TrimSuffix(strings.TrimSuffix(s, "000"), "000")
	return strings.TrimSuffix(s, ".000") + t.Format("Z07:00")
}
