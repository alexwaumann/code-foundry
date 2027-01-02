// Package refuse says what kind of refusal an error is, for whoever asked: a page, a watch, a
// plugin, a script. They act on the difference: after unavailable a watch asks again and a
// script may try again, where not-applicable stays until what the call names or comes from
// changes, and asking again only gets the same no.
//
// A refusal is not-applicable unless it says otherwise: a store's ErrFailedPrecondition, and a
// bare connect.CodeFailedPrecondition, read as not-applicable everywhere (cmd/code-foundry's
// errorCode, the window's pageFailure, the plugin store's ServiceErrorCode). So only what may
// pass while the call stays the same is marked, with Passing: what waits on something in
// flight, such as a thread that is starting, a reset, a lock, a running operation or a network
// answer. In doubt, it is Passing: one retry too many costs less than a watch that stops with
// an empty view. cmd/codelint holds the stores, the API and the commands to it.
//
// Two more say what the caller does next: Changed, what the call was made over has moved on
// since it was shown (read it again, then ask anew), and Gone, what it names is not there any
// more.
package refuse

import (
	"errors"
	"fmt"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

var (
	// ErrPassing matches a refusal that may pass while the call stays the same (Passing).
	ErrPassing = errors.New("not available now")
	// ErrNotApplicable matches a refusal that says that it is not-applicable (NotApplicable),
	// which any refusal is that says nothing.
	ErrNotApplicable = errors.New("not available in this context")
	// ErrChanged matches a refusal of a call made over what has moved on since (Changed).
	ErrChanged = errors.New("changed since it was shown")
	// ErrGone matches a refusal of what is not there any more (Gone).
	ErrGone = errors.New("not there any more")
)

// Passing is a refusal that may pass while the call stays the same: fmt.Errorf's words,
// unchanged, matching ErrPassing as well as what they wrap, such as a store's
// ErrFailedPrecondition:
//
//	refuse.Passing("%w: thread %s is starting; try again in a moment", ErrFailedPrecondition, id)
func Passing(format string, args ...any) error {
	return &refusal{err: fmt.Errorf(format, args...), kind: ErrPassing}
}

// NotApplicable is a refusal that the same call always gets, until what it names or comes from
// changes: fmt.Errorf's words, matching ErrNotApplicable. A store's refusal needs it only where
// it would otherwise match ErrPassing, as one that wraps a Passing error does.
func NotApplicable(format string, args ...any) error {
	return &refusal{err: fmt.Errorf(format, args...), kind: ErrNotApplicable}
}

// Changed is a refusal of a call made over what has moved on since it was shown, such as a pull
// request with new commits: fmt.Errorf's words, matching ErrChanged. Who shows it reads it again.
func Changed(format string, args ...any) error {
	return &refusal{err: fmt.Errorf(format, args...), kind: ErrChanged}
}

// Gone is a refusal of what the call names and is not there any more, such as a folder that was
// moved or a request that was answered: fmt.Errorf's words, matching ErrGone.
func Gone(format string, args ...any) error {
	return &refusal{err: fmt.Errorf(format, args...), kind: ErrGone}
}

// refusal is an error of this package: its words, matching its kind as well as what the words
// wrap.
type refusal struct {
	err, kind error
}

func (e *refusal) Error() string { return e.err.Error() }

func (e *refusal) Unwrap() []error { return []error{e.kind, e.err} }

// Code is the code that err says of itself, if it is a refusal of this package. The outermost
// mark says it, so that a NotApplicable over a Passing error is not-applicable. An error that
// wraps a kind by hand says it too, such as command.AbsentError for a plugin that is not
// running, which matches ErrPassing.
func Code(err error) (pageapi.ErrorCode, bool) {
	var r *refusal
	if errors.As(err, &r) {
		return codes[r.kind], true
	}
	for _, kind := range byHand {
		if errors.Is(err, kind) {
			return codes[kind], true
		}
	}
	return "", false
}

// byHand are the kinds in the order Code looks for them in an error that wraps one by hand.
var byHand = []error{ErrPassing, ErrChanged, ErrGone, ErrNotApplicable}

// codes are what each kind of refusal says.
var codes = map[error]pageapi.ErrorCode{
	ErrPassing:       pageapi.Unavailable,
	ErrNotApplicable: pageapi.NotApplicable,
	ErrChanged:       pageapi.Changed,
	ErrGone:          pageapi.NotFound,
}

// Connect is err as a Connect error of code. A refusal of this package is FailedPrecondition
// whatever code says, with its own code in a PageCallFailure detail, which the CLI, the window
// and the plugin store read before the Connect code. It is never CodeUnavailable, which tells
// the window that the daemon is out of reach (gui/frontend/src/api/endpoint.ts
// isTransportError).
func Connect(code connect.Code, err error) *connect.Error {
	c, ok := Code(err)
	if !ok {
		return connect.NewError(code, err)
	}
	return Said(c, err)
}

// Said is err with the code c: FailedPrecondition, with c in a PageCallFailure detail, for what
// another package's error is, such as the GitHub store's signed out (unavailable), or a thread
// whose transcript is gone (failed, no refusal of the call). It stays FailedPrecondition for
// not-found as well, as the window's own checks of the code know it (isFailedPrecondition).
func Said(c pageapi.ErrorCode, err error) *connect.Error {
	out := connect.NewError(connect.CodeFailedPrecondition, err)
	if d, derr := connect.NewErrorDetail(&v1.PageCallFailure{Code: string(c)}); derr == nil {
		out.AddDetail(d)
	}
	return out
}

// WireCode is the code that a Connect error from another process says in its PageCallFailure
// detail, as Connect and Said write it.
func WireCode(ce *connect.Error) (pageapi.ErrorCode, bool) {
	for _, d := range ce.Details() {
		if m, err := d.Value(); err == nil {
			if f, ok := m.(*v1.PageCallFailure); ok && f.GetCode() != "" {
				return pageapi.ErrorCode(f.GetCode()), true
			}
		}
	}
	return "", false
}
