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
	// Was is its was tag: the name of an argument in a version that pages were written for.
	// The host takes it for Name. The generated types and the docs do not have it.
	Was string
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
			Name: name, Type: f.Type, Doc: f.Tag.Get("doc"), Was: f.Tag.Get("was"),
			Optional: strings.Contains(options, "omitempty") || strings.Contains(options, "omitzero"),
			Text:     strings.Contains(options, "string"),
		})
	}
	return out
}

// Thread is a thread's id among an operation's arguments. The host puts it there, so that the
// provider knows the thread like any other argument and pages of two threads never share a
// read. A plugin's page cannot give one.
//
// An operation that Needs a LinkedThread embeds OnThread. One that only takes its default from
// the thread has an optional field of its own (omitempty): the tab's thread, or "" without
// one, and always "" for a page that is not a plugin's.
type Thread string

// OnThread is the argument of an operation on one thread.
type OnThread struct {
	ID Thread `json:"id" doc:"The thread. A plugin's page has one from its tab and leaves this out; any other page names it."`
}

// ThreadOf is the Thread in args, a pointer to an operation's arguments, to read or to set.
// It is nil if they have none.
func ThreadOf(args any) *Thread {
	v := reflect.ValueOf(args).Elem()
	for _, f := range reflect.VisibleFields(v.Type()) {
		if f.Type == reflect.TypeFor[Thread]() {
			return v.FieldByIndex(f.Index).Addr().Interface().(*Thread)
		}
	}
	return nil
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
