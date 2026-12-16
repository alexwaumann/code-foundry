package plugin

import (
	"bytes"
	"cmp"
	"encoding/json"
	"fmt"
	"maps"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

const (
	// maxSelected is how many paths a selection may have, and maxSelectedPath how many bytes one
	// may take. Every field of the largest declared result is fewer than that, and none is so
	// deep, so they only keep a page from having the host check and remember any amount of text.
	maxSelected     = 512
	maxSelectedPath = 256
)

// selection is which fields of a read's result its caller gets. The zero one is all of them.
//
// It is dotted paths in the declared JSON names, such as "title" and "checks.state". A path
// goes through a list to each of its elements, and one that ends at an object or a list takes
// it whole. What comes out has the declared shape, with the other fields left out of it. A
// null on the way stays null, and an optional field that is not there stays away.
type selection struct {
	// key is the same for every selection of the same fields, in whichever order the paths came.
	key    string
	fields selected
}

// selected is what to keep of an object's members: nil is all of one, anything else what to
// keep of it in turn.
type selected map[string]selected

// selectionOf checks paths against the declared result of op.
func selectionOf(op pageapi.Operation, paths []string) (selection, error) {
	if len(paths) == 0 {
		return selection{}, nil
	}
	if len(paths) > maxSelected {
		return selection{}, fmt.Errorf("%w: select takes at most %d fields", ErrInvalidArgument, maxSelected)
	}
	fields := selected{}
	for _, path := range paths {
		if len(path) > maxSelectedPath {
			return selection{}, fmt.Errorf("%w: a path of select is at most %d characters", ErrInvalidArgument, maxSelectedPath)
		}
		if !declares(op.Result(), path) {
			return selection{}, fmt.Errorf("%w: %w", ErrInvalidArgument, undeclared(op, path))
		}
		fields.add(path)
	}
	return selection{key: strings.Join(fields.paths("", nil), ","), fields: fields}, nil
}

// undeclared says that op's result has no field at path, and where it is now if it moved.
func undeclared(op pageapi.Operation, path string) error {
	var now []string
	for _, to := range op.Moved(path) {
		if declares(op.Result(), to) {
			now = append(now, strconv.Quote(to))
		}
	}
	if now == nil {
		return fmt.Errorf("%s has no field %q to select", op.Name, path)
	}
	return fmt.Errorf("%s has no field %q any more: select %s", op.Name, path, strings.Join(now, " and "))
}

// declares reports a path to a field of t, or of what t points to or lists.
func declares(t reflect.Type, path string) bool {
	for t.Kind() == reflect.Pointer || t.Kind() == reflect.Slice {
		t = t.Elem()
	}
	if t.Kind() != reflect.Struct || t == reflect.TypeFor[time.Time]() {
		return false
	}
	name, below, deeper := strings.Cut(path, ".")
	for _, f := range pageapi.Fields(t) {
		if f.Name == name {
			return !deeper || declares(f.Type, below)
		}
	}
	return false
}

// add keeps what path names, unless something above it is kept whole.
func (s selected) add(path string) {
	name, below, deeper := strings.Cut(path, ".")
	has, there := s[name]
	switch {
	case !deeper:
		s[name] = nil
	case !there:
		has = selected{}
		s[name] = has
		has.add(below)
	case has != nil:
		has.add(below)
	}
}

// paths are the shortest that say the same, in order.
func (s selected) paths(above string, out []string) []string {
	for _, name := range slices.Sorted(maps.Keys(s)) {
		if below := s[name]; below != nil {
			out = below.paths(above+name+".", out)
		} else {
			out = append(out, above+name)
		}
	}
	return out
}

// of is what the caller gets of whole: its fields, and the error if there is one.
// MaxReadBytes is about this and not about whole. It limits what goes through the window into
// a page, and a page whose pull request is too long for that can still have its title. The one
// that selected too much has nothing then: what it had is of an older value than the others'.
func (s selection) of(whole ResourceSnapshot) ResourceSnapshot {
	if whole.Data == nil {
		return whole
	}
	// why is the error of fields that cannot be had: that of the whole if it has one, since
	// everybody is told the same of what is wrong with the resource.
	none := func(why error) ResourceSnapshot {
		return ResourceSnapshot{Err: cmp.Or(whole.Err, why), Cleared: true}
	}
	out := whole.Data
	if s.fields != nil {
		p := projector{in: whole.Data}
		if !p.value(s.fields) || p.pos != len(p.in) {
			return none(fmt.Errorf("%w: %w", ErrFailedPrecondition, pageapi.Errorf(pageapi.Failed, "the host wrote a result it cannot read")))
		}
		out = p.out
	}
	if len(out) > MaxReadBytes {
		return none(tooLarge(MaxReadBytes))
	}
	return ResourceSnapshot{Data: out, Err: whole.Err}
}

// projector copies the selected members of a JSON text, byte for byte, so that equal fields
// compare equal. It makes no values of the text, which is many times cheaper for the large ones
// that a small selection is for.
//
// The text is the host's own (EncodeResult, ProtoJSON) and so has no spaces. Every method is
// false for one that is not like that, and none reads past its end.
type projector struct {
	in  json.RawMessage
	pos int
	out []byte
}

// next is the byte to read, 0 at the end.
func (p *projector) next() byte {
	if p.pos < len(p.in) {
		return p.in[p.pos]
	}
	return 0
}

// take reads c, if it is next.
func (p *projector) take(c byte) bool {
	if p.next() != c {
		return false
	}
	p.pos++
	return true
}

// value copies the next value: all of it, or what keep says of an object or of each object in
// a list. What is neither is null.
func (p *projector) value(keep selected) bool {
	if keep != nil && p.next() == '{' {
		return p.object(keep)
	}
	if keep != nil && p.next() == '[' {
		return p.list(keep)
	}
	from := p.pos
	if !p.skip() {
		return false
	}
	p.out = append(p.out, p.in[from:p.pos]...)
	return true
}

func (p *projector) list(keep selected) bool {
	p.pos++
	p.out = append(p.out, '[')
	for p.next() != ']' {
		if !p.value(keep) {
			return false
		}
		if p.take(',') {
			p.out = append(p.out, ',')
		} else if p.next() != ']' {
			return false
		}
	}
	p.pos++
	p.out = append(p.out, ']')
	return true
}

func (p *projector) object(keep selected) bool {
	p.pos++
	p.out = append(p.out, '{')
	for first := true; p.next() != '}'; {
		from := p.pos
		if !p.text() || !p.take(':') {
			return false
		}
		below, kept := keep[string(p.in[from+1:p.pos-2])]
		if kept {
			if !first {
				p.out = append(p.out, ',')
			}
			first = false
			p.out = append(p.out, p.in[from:p.pos]...)
			if !p.value(below) {
				return false
			}
		} else if !p.skip() {
			return false
		}
		if !p.take(',') && p.next() != '}' {
			return false
		}
	}
	p.pos++
	p.out = append(p.out, '}')
	return true
}

// skip passes over one value.
func (p *projector) skip() bool {
	from := p.pos
	for depth := 0; p.pos < len(p.in); {
		switch p.in[p.pos] {
		case '"':
			if !p.text() {
				return false
			}
			if depth == 0 {
				return true
			}
			continue
		case '{', '[':
			depth++
		case '}', ']':
			if depth == 0 {
				return p.pos > from
			}
			if depth--; depth == 0 {
				p.pos++
				return true
			}
		case ',':
			if depth == 0 {
				return p.pos > from
			}
		}
		p.pos++
	}
	// The whole text was one number, true, false or null.
	return p.pos > from && p.in[from] != '{' && p.in[from] != '['
}

// text passes over a string, its quotes included.
func (p *projector) text() bool {
	if !p.take('"') {
		return false
	}
	for {
		n := bytes.IndexByte(p.in[p.pos:], '"')
		if n < 0 {
			return false
		}
		end := p.pos + n
		// A quote after an odd number of backslashes is part of the text.
		escapes := 0
		for end-escapes > p.pos && p.in[end-escapes-1] == '\\' {
			escapes++
		}
		p.pos = end + 1
		if escapes%2 == 0 {
			return true
		}
	}
}
