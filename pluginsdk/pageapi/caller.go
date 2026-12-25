package pageapi

import (
	"errors"
	"reflect"
	"time"
)

// Readable is a declared read together with the types of its arguments and its result: a
// ReadOp or a WatchOp. It is how a generic function (pluginsdk.Read) takes a declaration such
// as PRDetail and learns both types from it.
type Readable[A, R any] interface {
	Declaration() Operation
	types(A) R
}

// Declaration is the operation itself.
func (o Operation) Declaration() Operation { return o }

func (ReadOp[A, R]) types(A) (r R)  { return r }
func (WatchOp[A, R]) types(A) (r R) { return r }

// Resource is the read called name, for a caller that has no page: a plugin's backend, or
// somebody at the command line. They read and watch what a page does, except for the few
// reads that only an open page has a use for. The error says why there is none to have, and
// its code is Invalid: the same call fails again. Outside the promise: only the app uses it.
func Resource(name string, watch bool) (Operation, error) {
	op, ok := Lookup(name)
	if !ok {
		return Operation{}, Errorf(Invalid, "there is no resource %q", name)
	}
	return op, op.CheckCaller(watch)
}

// Resources are all that Resource gives, by name. Outside the promise: only the app uses it.
func Resources() []Operation {
	var out []Operation
	for _, op := range Operations() {
		if op.CheckCaller(false) == nil {
			out = append(out, op)
		}
	}
	return out
}

// CheckCaller says why a caller without a page cannot read the operation, or watch it.
func (o Operation) CheckCaller(watch bool) error {
	switch {
	case o.Kind != Read:
		return Errorf(Invalid, "%s is not a resource: it does something and returns no data", o.Name)
	case o.Needs == InstalledPlugin:
		return Errorf(Invalid, "%s is only for an open page of a plugin: it is about the tab that the page is in", o.Name)
	case o.Needs == OwnFile:
		return Errorf(Invalid, "%s is only for a plugin's view of a File tab: it is about the file that the tab shows", o.Name)
	case watch && !o.Watch:
		return Errorf(Invalid, "%s cannot be watched, only read", o.Name)
	}
	return nil
}

// CallerArgs are the arguments of a caller without a page. It may name a thread wherever the
// operation has one, also where that only gives another argument its default. Such a caller may
// be in a thread itself, which the host then takes for one that is left out.
func (o Operation) CallerArgs() []Field { return o.arguments(true) }

// Paths are all the fields that a selection may name, in the order they are declared. The path
// to an object or a list takes it whole, and those of its own fields follow it.
func (o Operation) Paths() []string { return paths(o.result, "", nil) }

func paths(t reflect.Type, above string, within []reflect.Type) []string {
	for t.Kind() == reflect.Pointer || t.Kind() == reflect.Slice {
		t = t.Elem()
	}
	if t.Kind() != reflect.Struct || t == reflect.TypeFor[time.Time]() {
		return nil
	}
	for _, w := range within {
		if w == t {
			return nil // a type that has itself among its fields
		}
	}
	var out []string
	for _, f := range Fields(t) {
		out = append(out, above+f.Name)
		out = append(out, paths(f.Type, above+f.Name+".", append(within[:len(within):len(within)], t))...)
	}
	return out
}

// CodeOf is the code of a failed read or watch: "" for nil, and Failed for an error that says
// none.
func CodeOf(err error) ErrorCode {
	if err == nil {
		return ""
	}
	if coded := (*Error)(nil); errors.As(err, &coded) {
		return coded.Code
	}
	return Failed
}
