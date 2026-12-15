package plugin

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

// encodeResult writes a declared result as its type promises it to a page. The compiler has
// checked the fields. What it cannot check is seen to here: a list that is nil is an empty
// one, an enum with another value than the declared ones, a number under its min and one that
// is none are an error, and a time is spelled as in the app's protobuf messages, which a page
// gets from the other reads and its events.
func encodeResult[R any](op pageapi.Operation) func(R) (json.RawMessage, error) {
	return func(r R) (json.RawMessage, error) { return EncodeResult(r, op.Name) }
}

// EncodeResult writes a value of a declared result type, also for an event that has what a
// read returns. An error names the value by what.
func EncodeResult(result any, what string) (json.RawMessage, error) {
	var w resultWriter
	if err := w.value(reflect.ValueOf(result), what); err != nil {
		return nil, err
	}
	return w.Bytes(), nil
}

// resultWriter writes what encoding/json would, but for the differences above.
type resultWriter struct{ bytes.Buffer }

func (w *resultWriter) value(v reflect.Value, at string) error {
	t := v.Type()
	switch {
	case t == reflect.TypeFor[time.Time]():
		return w.plain(wireTime(v.Interface().(time.Time)))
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

// members writes the fields of a struct, an embedded one's among them.
func (w *resultWriter) members(v reflect.Value, at string, first *bool) error {
	for i := range v.NumField() {
		f, member := v.Type().Field(i), v.Field(i)
		tag, tagged := f.Tag.Lookup("json")
		if f.Anonymous && !tagged {
			if err := w.members(member, at, first); err != nil {
				return err
			}
			continue
		}
		name, options, _ := strings.Cut(tag, ",")
		if leftOut(member, options) {
			continue
		}
		if least := pageapi.MinOf(f.Tag); least != nil && member.CanInt() && member.Int() < int64(*least) {
			return pageapi.Errorf(pageapi.Failed, "%s.%s is %d, less than %d", at, name, member.Int(), *least)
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

// wireTime spells t as protojson does: in UTC, with 0, 3, 6 or 9 digits of a second.
func wireTime(t time.Time) string {
	s := t.UTC().Format("2006-01-02T15:04:05.000000000")
	s = strings.TrimSuffix(strings.TrimSuffix(s, "000"), "000")
	return strings.TrimSuffix(s, ".000") + "Z"
}
