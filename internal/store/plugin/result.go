package plugin

import (
	"bytes"
	"encoding/json"
	"reflect"
	"slices"
	"strings"
	"time"

	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// encodeResult writes a declared result as its type promises it to a page. The compiler has
// checked the fields. What it cannot check, a list that is nil and a value its enum does not
// have, is seen to here.
func encodeResult[R any](op pageapi.Operation) func(R) (json.RawMessage, error) {
	return func(r R) (json.RawMessage, error) {
		v, err := promised(reflect.ValueOf(&r).Elem(), op.Name)
		if err != nil {
			return nil, err
		}
		var b bytes.Buffer
		enc := json.NewEncoder(&b)
		enc.SetEscapeHTML(false) // a file or a patch is full of < and &
		if err := enc.Encode(v.Interface()); err != nil {
			return nil, err
		}
		return bytes.TrimSuffix(b.Bytes(), []byte("\n")), nil
	}
}

// promised is a copy of v in which every nil slice is an empty one, or an error for an enum
// with another value than the declared ones. The provider may share v with others.
func promised(v reflect.Value, at string) (reflect.Value, error) {
	t := v.Type()
	switch {
	case t == reflect.TypeFor[time.Time]() || t == reflect.TypeFor[string]():
	case t.Kind() == reflect.String:
		if values := pageapi.Values(t); values != nil && !slices.Contains(values, v.String()) {
			return v, pageapi.Errorf(pageapi.Failed, "%s is %q, not one of %q", at, v.String(), values)
		}
	case t.Kind() == reflect.Pointer && !v.IsNil():
		to, err := promised(v.Elem(), at)
		if err != nil {
			return v, err
		}
		v = reflect.New(t.Elem())
		v.Elem().Set(to)
	case t.Kind() == reflect.Slice && v.Len() == 0:
		return reflect.MakeSlice(t, 0, 0), nil
	case t.Kind() == reflect.Slice && t.Elem().Kind() != reflect.Uint8:
		list := reflect.MakeSlice(t, v.Len(), v.Len())
		for i := range v.Len() {
			e, err := promised(v.Index(i), at+"[]")
			if err != nil {
				return v, err
			}
			list.Index(i).Set(e)
		}
		v = list
	case t.Kind() == reflect.Struct:
		object := reflect.New(t).Elem()
		for i := range t.NumField() {
			name, options, _ := strings.Cut(t.Field(i).Tag.Get("json"), ",")
			f := v.Field(i)
			// One that is left out promises nothing.
			if !f.IsZero() || !strings.Contains(options, "omit") {
				var err error
				if f, err = promised(f, strings.TrimSuffix(at+"."+name, ".")); err != nil {
					return v, err
				}
			}
			object.Field(i).Set(f)
		}
		v = object
	}
	return v, nil
}
