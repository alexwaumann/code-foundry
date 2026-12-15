package plugin

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"slices"
	"time"

	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/proto"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// Reader provides one declared read (pluginsdk/pageapi), whose arguments are an A.
//
// The manager has already checked the arguments against the declaration: there is no unknown
// name, nothing required is missing, and an enum has one of its values. It also decides who
// may read, so a Reader is never told who asks.
type Reader[A any] interface {
	// Normalize checks what the declaration cannot say and rewrites the arguments to one
	// spelling. Pages whose arguments are then equal share one read and one watch, so two
	// spellings of the same thing must come out the same, and what comes out must be all
	// the result depends on. The text of an error is for the page's author.
	Normalize(*A) error
	// Read returns the value as JSON with the fields of the declared result and no others.
	// An error with a code (pageapi.Errorf) gives the page that code. The manager limits the
	// time and the size.
	Read(context.Context, A) (json.RawMessage, error)
}

// Watcher provides a read that can also be watched.
type Watcher[A any] interface {
	Reader[A]
	// Changes are the reasons to read again, such as On an event or Every interval. They run
	// while somebody watches these arguments. A read that gives an equal value reaches
	// nobody, so one reason too many costs a read and one too few a stale page.
	Changes(A) []Change
}

// Change calls changed whenever the value may have changed, until ctx ends. It must be
// listening when it returns, since the first read follows, and must not block. changed
// returns at once and may be called at any time; calls during a read make one more read.
type Change func(ctx context.Context, changed func())

// On is a change at every event of type T that concerns the arguments, or at every one of
// them if concerns is nil.
func On[T any](b *bus.Bus, concerns func(T) bool) Change {
	return func(ctx context.Context, changed func()) {
		sub := bus.Subscribe[T](b, bus.DefaultBuffer)
		go func() {
			defer sub.Close()
			for {
				select {
				case <-ctx.Done():
					return
				case e := <-sub.C():
					// Any of the events a full queue dropped may have been the one.
					if sub.Missed() || concerns == nil || concerns(e) {
						changed()
					}
				}
			}
		}()
	}
}

// Every is a change each d, for a source that stops following what nobody reads for a while.
func Every(d time.Duration) Change {
	return func(ctx context.Context, changed func()) {
		tick := time.NewTicker(d)
		go func() {
			defer tick.Stop()
			for {
				select {
				case <-ctx.Done():
					return
				case <-tick.C:
					changed()
				}
			}
		}()
	}
}

// Provider is a declared read with the code that answers it: OneShot or Watched.
type Provider struct {
	op   pageapi.Operation
	open func(raw string) (pageRead, error)
}

// Operation is the one it answers.
func (p Provider) Operation() pageapi.Operation { return p.op }

// OneShot provides a read that cannot be watched.
func OneShot[A any](op pageapi.ReadOp[A], r Reader[A]) Provider {
	return provide(op.Operation, r, func(A) []Change { return nil })
}

// Watched provides a read that can be watched.
func Watched[A any](op pageapi.WatchOp[A], w Watcher[A]) Provider {
	return provide(op.Operation, Reader[A](w), w.Changes)
}

// readKey names what a read returns: everybody with the same key may share it.
type readKey struct{ op, args string }

func keyOf[A any](op pageapi.Operation, normalized A) readKey {
	raw, _ := json.Marshal(normalized) // plain values (the pageapi test)
	return readKey{op.Name, string(raw)}
}

// pageRead is a read with its arguments, ready to run.
type pageRead struct {
	key     readKey
	read    func(context.Context) (json.RawMessage, error)
	changes func() []Change
}

func provide[A any](op pageapi.Operation, r Reader[A], changes func(A) []Change) Provider {
	return Provider{op: op, open: func(raw string) (pageRead, error) {
		args, err := decodeArgs[A](op, raw)
		if err != nil {
			return pageRead{}, err
		}
		if err := r.Normalize(&args); err != nil {
			return pageRead{}, fmt.Errorf("%w: %w", ErrInvalidArgument, err)
		}
		return pageRead{
			key:     keyOf(op, args),
			read:    func(ctx context.Context) (json.RawMessage, error) { return r.Read(ctx, args) },
			changes: func() []Change { return changes(args) },
		}, nil
	}}
}

const maxArgsBytes = 8 << 10

// decodeArgs checks a page's argument object against the declaration: its exact names, their
// types and values, and that the required ones are there. Nothing is null.
func decodeArgs[A any](op pageapi.Operation, raw string) (A, error) {
	var args A
	fields, err := argFields(op.Name, raw, pageapi.Names(op.Args()))
	if err != nil {
		return args, err
	}
	for _, f := range op.Args() {
		value, ok := fields[f.Name]
		if !ok {
			if !f.Optional {
				return args, fmt.Errorf("%w: %s needs %q", ErrInvalidArgument, op.Name, f.Name)
			}
			continue
		}
		v := reflect.New(f.Type)
		err := decodeArg(op.Name, f.Name, value, v.Interface())
		if values := pageapi.Values(f.Type); err == nil && values != nil && !slices.Contains(values, v.Elem().String()) {
			err = fmt.Errorf("%w: invalid %s argument %q: expected one of %q", ErrInvalidArgument, op.Name, f.Name, values)
		}
		if err != nil {
			return args, err
		}
	}
	if err := json.Unmarshal([]byte(raw), &args); err != nil {
		return args, fmt.Errorf("%w: invalid %s arguments", ErrInvalidArgument, op.Name)
	}
	return args, nil
}

// argFields are the members of a page's argument object, none of them outside names.
func argFields(op, raw string, names []string) (map[string]json.RawMessage, error) {
	var fields map[string]json.RawMessage
	if len(raw) > maxArgsBytes || json.Unmarshal([]byte(raw), &fields) != nil || fields == nil {
		return nil, fmt.Errorf("%w: expected an argument object of at most %d KiB", ErrInvalidArgument, maxArgsBytes>>10)
	}
	for name := range fields {
		if !slices.Contains(names, name) {
			return nil, fmt.Errorf("%w: %s does not accept %q", ErrInvalidArgument, op, name)
		}
	}
	return fields, nil
}

func decodeArg(op, name string, raw json.RawMessage, into any) error {
	if string(raw) == "null" || json.Unmarshal(raw, into) != nil {
		return fmt.Errorf("%w: invalid %s argument %q", ErrInvalidArgument, op, name)
	}
	return nil
}

// ReadErrorCode is the code a page gets beside the text of a failed read or watch.
func ReadErrorCode(err error) pageapi.ErrorCode {
	var coded *pageapi.Error
	switch {
	case errors.Is(err, ErrInvalidArgument):
		return pageapi.Invalid
	case errors.As(err, &coded):
		return coded.Code
	case errors.Is(err, ErrNotFound):
		return pageapi.NotFound
	case errors.Is(err, context.DeadlineExceeded), errors.Is(err, ErrUnavailable), errors.Is(err, ErrClosed):
		return pageapi.Unavailable
	}
	return pageapi.Failed
}

// ProtoJSON is a message as a page gets it: every field, also one with its zero value, and
// always the same bytes for the same message, so that equal values compare equal.
func ProtoJSON(m proto.Message) (json.RawMessage, error) {
	raw, err := (protojson.MarshalOptions{EmitDefaultValues: true}).Marshal(m)
	if err != nil {
		return nil, err
	}
	// protojson varies its whitespace between builds.
	var buf bytes.Buffer
	if err := json.Compact(&buf, raw); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

// byName is the providers by operation. Two for one operation, or one for none, is a mistake
// in the program.
func byName(providers []Provider) (map[string]Provider, error) {
	out := make(map[string]Provider, len(providers))
	for _, p := range providers {
		if op, ok := pageapi.Lookup(p.op.Name); !ok || op != p.op {
			return nil, fmt.Errorf("a provider for %q, which is not declared", p.op.Name)
		}
		if _, ok := out[p.op.Name]; ok {
			return nil, fmt.Errorf("two providers for %s", p.op.Name)
		}
		out[p.op.Name] = p
	}
	return out, nil
}

// CheckProviders reports a declared read that none of these providers answers, or that two
// of them do, so that a declaration without its provider is found by a test.
func CheckProviders(providers []Provider) error {
	all, err := byName(append(legacyProviders(&Manager{}), providers...))
	if err != nil {
		return err
	}
	for _, op := range pageapi.Operations() {
		_, provided := all[op.Name]
		switch {
		case op == pageapi.CompanionStatus.Operation:
			// About the calling tab's own terminal, so the plugin's actor answers it.
		case slices.Contains(legacyCommands, op):
			if provided {
				return fmt.Errorf("%s has a provider and is still one of legacyCommands", op.Name)
			}
		case op.Kind == pageapi.Read && !provided:
			return fmt.Errorf("%s has no provider", op.Name)
		}
	}
	return nil
}
