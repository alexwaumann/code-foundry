package command

import (
	"fmt"

	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// A command that cannot run says which of two kinds of refusal it is, because a page and a
// watch act on the difference: unavailable may pass by itself, and whoever follows the value
// asks again (pageapi.ErrorCode.Retried), where not-applicable stays until what the call names
// or comes from changes, and asking again only gets the same no.
//
//   - Passing: no window to ask in, the question closed a moment ago, a plugin that does not
//     run. The same call may get through in a moment.
//   - NotApplicable: a folder without git, a project that has an origin already, a thread that
//     asks for what is the user's to start. The same call is refused again.
//
// In this package only Passing makes the first (cmd/codelint), so that a refusal does not end
// up unavailable by habit.

// Passing is a refusal that may pass while the call stays the same: fmt.Errorf's words, with
// the code unavailable, matching ErrUnavailable.
func Passing(format string, args ...any) error {
	return refused(pageapi.Unavailable, ErrUnavailable, fmt.Errorf(format, args...))
}

// NotApplicable is a refusal that the same call would always get, until what it names or comes
// from changes: fmt.Errorf's words, with the code not-applicable, matching ErrNotApplicable.
func NotApplicable(format string, args ...any) error {
	return refused(pageapi.NotApplicable, ErrNotApplicable, fmt.Errorf(format, args...))
}

func refused(code pageapi.ErrorCode, kind, err error) error {
	return Failed(&pageapi.Error{Code: code, Err: &refusal{err: err, kind: kind}})
}

// refusal is the words of a Passing or NotApplicable error, matching its kind as well as what
// the words wrap.
type refusal struct {
	err, kind error
}

func (e *refusal) Error() string { return e.err.Error() }

func (e *refusal) Unwrap() []error { return []error{e.kind, e.err} }
