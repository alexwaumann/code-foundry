package pageapi

import (
	"reflect"
	"strconv"
	"strings"
)

// Field is one member of a JSON object: an argument, or part of a result. Outside the promise:
// only the app uses it.
type Field struct {
	Name string
	Type reflect.Type
	// Optional: it may be left out. Its json tag says omitempty or omitzero.
	Optional bool
	// Text: a number written as a JSON string, as an int64 is. Its json tag says string.
	Text bool
	// Doc is its doc tag.
	Doc string
	// Min is its min tag, the smallest a number may be: nil without one.
	Min *int32
	// Max is its max tag, the most characters a text may have: 0 without one. The text may
	// then take more room than the arguments share (Operation.ArgsLimit).
	Max int
}

// Fields are the members of the JSON object a struct type is written as. An embedded
// struct's are among them, where it stands; those of a pointer to one are optional. Outside the
// promise: only the app uses it.
func Fields(t reflect.Type) []Field {
	var out []Field
	for i := range t.NumField() {
		f := t.Field(i)
		tag, tagged := f.Tag.Lookup("json")
		if f.Anonymous && !tagged {
			embedded := f.Type
			if embedded.Kind() == reflect.Pointer {
				embedded = embedded.Elem()
			}
			for _, field := range Fields(embedded) {
				field.Optional = field.Optional || f.Type.Kind() == reflect.Pointer
				out = append(out, field)
			}
			continue
		}
		name, options, _ := strings.Cut(tag, ",")
		out = append(out, Field{
			Name: name, Type: f.Type, Doc: f.Tag.Get("doc"), Min: MinOf(f.Tag), Max: maxOf(f.Tag),
			Optional: strings.Contains(options, "omitempty") || strings.Contains(options, "omitzero"),
			Text:     strings.Contains(options, "string"),
		})
	}
	return out
}

// MinOf is a field's min tag (Field.Min). The package's test finds one that is no number.
// Outside the promise: only the app uses it.
func MinOf(tag reflect.StructTag) *int32 {
	n, err := strconv.ParseInt(tag.Get("min"), 10, 32)
	if err != nil {
		return nil
	}
	least := int32(n)
	return &least
}

func maxOf(tag reflect.StructTag) int {
	n, _ := strconv.Atoi(tag.Get("max"))
	return n
}

// Thread is a thread's id among an operation's arguments. The host puts it there, so that the
// provider knows the thread like any other argument and pages of two threads never share a
// read.
//
// An operation that Needs a LinkedThread embeds OnThread, and a plugin's page cannot give
// another thread than its tab's. One on a thread that is open to AnyPage has a required field of
// its own, which any page may give and which is otherwise the tab's thread; without either the
// host refuses the call. One that only takes its default from the thread has an optional field
// (omitempty), which no page gives: the tab's thread, or "" without one, and always "" for a
// page that is not a plugin's.
type Thread string

// OnThread is the argument of an operation on one thread.
type OnThread struct {
	Thread Thread `json:"thread" doc:"The thread. A plugin's page has one from its tab and leaves this out; any other page names it."`
}

// ThreadOf is the Thread in args, a pointer to an operation's arguments, to read or to set.
// It is nil if they have none. Outside the promise: only the app uses it.
func ThreadOf(args any) *Thread {
	v := reflect.ValueOf(args).Elem()
	for _, f := range reflect.VisibleFields(v.Type()) {
		if f.Type == reflect.TypeFor[Thread]() {
			return v.FieldByIndex(f.Index).Addr().Interface().(*Thread)
		}
	}
	return nil
}

// Enum is a string type that has only the values it lists. Outside the promise: only the app uses it.
type Enum interface{ Values() []string }

// Values are an Enum type's values, nil for any other type. Outside the promise: only the app
// uses it.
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
