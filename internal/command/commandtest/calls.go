package commandtest

import (
	"reflect"
	"sync"
	"time"

	"google.golang.org/protobuf/proto"
)

// Calls records a backend's calls in order: the request message of an RPC, and for a plain method
// its parameters, as the struct it takes or as one named after the call, such as KillTerminal.
// Shared, when set, records them too: give several fakes the same Shared log to see the order of
// calls across them.
type Calls struct {
	Shared *Calls

	mu   sync.Mutex
	reqs []any
}

func (c *Calls) record(m any) {
	c.mu.Lock()
	c.reqs = append(c.reqs, m)
	c.mu.Unlock()
	if c.Shared != nil {
		c.Shared.record(m)
	}
}

// Requests returns the recorded calls.
func (c *Calls) Requests() []any {
	c.mu.Lock()
	defer c.mu.Unlock()
	return append([]any(nil), c.reqs...)
}

// Equal compares two recorded calls: messages as proto.Equal does, also inside a struct, and with
// a nil slice or map equal to an empty one, as in a message.
func Equal(a, b any) bool { return equal(reflect.ValueOf(a), reflect.ValueOf(b)) }

func equal(a, b reflect.Value) bool {
	if !a.IsValid() || !b.IsValid() {
		return a.IsValid() == b.IsValid()
	}
	if a.Type() != b.Type() {
		return false
	}
	if a.CanInterface() {
		if x, ok := a.Interface().(proto.Message); ok {
			return proto.Equal(x, b.Interface().(proto.Message))
		}
		if x, ok := a.Interface().(time.Time); ok {
			return x.Equal(b.Interface().(time.Time))
		}
	}
	switch a.Kind() {
	case reflect.Struct:
		for i := range a.NumField() {
			if !equal(a.Field(i), b.Field(i)) {
				return false
			}
		}
		return true
	case reflect.Slice:
		if a.Len() != b.Len() {
			return false
		}
		for i := range a.Len() {
			if !equal(a.Index(i), b.Index(i)) {
				return false
			}
		}
		return true
	case reflect.Map:
		return a.Len() == 0 && b.Len() == 0 || reflect.DeepEqual(a.Interface(), b.Interface())
	}
	return reflect.DeepEqual(a.Interface(), b.Interface())
}
