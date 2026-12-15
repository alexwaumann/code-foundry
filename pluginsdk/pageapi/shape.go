package pageapi

import (
	"reflect"
	"strings"
)

// Field is one member of a JSON object: an argument, or part of a result.
type Field struct {
	Name string
	Type reflect.Type
	// Optional: it may be left out. Its json tag says omitempty or omitzero.
	Optional bool
	// Text: a number written as a JSON string, as an int64 is. Its json tag says string.
	Text bool
	// Doc is its doc tag.
	Doc string
}

// Fields are the members of the JSON object a struct type is written as. An embedded
// struct's are among them, where it stands.
func Fields(t reflect.Type) []Field {
	var out []Field
	for i := range t.NumField() {
		f := t.Field(i)
		tag, tagged := f.Tag.Lookup("json")
		if f.Anonymous && !tagged {
			out = append(out, Fields(f.Type)...)
			continue
		}
		name, options, _ := strings.Cut(tag, ",")
		out = append(out, Field{
			Name: name, Type: f.Type, Doc: f.Tag.Get("doc"),
			Optional: strings.Contains(options, "omitempty") || strings.Contains(options, "omitzero"),
			Text:     strings.Contains(options, "string"),
		})
	}
	return out
}

// Enum is a string type that has only the values it lists.
type Enum interface{ Values() []string }

// Values are an Enum type's values, nil for any other type.
func Values(t reflect.Type) []string {
	if t.Kind() != reflect.String {
		return nil
	}
	e, ok := reflect.Zero(t).Interface().(Enum)
	if !ok {
		return nil
	}
	return e.Values()
}

// prefixed spells a wire enum's values.
func prefixed(prefix string, names ...string) []string {
	out := make([]string, len(names))
	for i, name := range names {
		out[i] = prefix + name
	}
	return out
}
