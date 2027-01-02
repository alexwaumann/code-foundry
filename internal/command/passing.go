package command

import (
	"github.com/alexwaumann/code-foundry/internal/refuse"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// A command that cannot run says which of two kinds of refusal it is, as internal/refuse says
// why: unavailable may pass by itself, and whoever follows the value asks again
// (pageapi.ErrorCode.Retried), where not-applicable stays until what the call names or comes
// from changes, and asking again only gets the same no.
//
//   - Passing: no window to ask in, the question closed a moment ago, a plugin that does not
//     run. The same call may get through in a moment.
//   - NotApplicable: a folder without git, a project that has an origin already, a thread that
//     asks for what is the user's to start. The same call is refused again.
//
// In this package only Passing makes the first (cmd/codelint), so that a refusal does not end
// up unavailable by habit.

// Passing is a refusal that may pass while the call stays the same: refuse.Passing, as the
// command's own failure with the code unavailable, matching ErrUnavailable.
func Passing(format string, args ...any) error {
	return Failed(&pageapi.Error{Code: pageapi.Unavailable, Err: refuse.Passing(format, args...)})
}

// NotApplicable is a refusal that the same call would always get, until what it names or comes
// from changes: refuse.NotApplicable, as the command's own failure with the code
// not-applicable, matching ErrNotApplicable.
func NotApplicable(format string, args ...any) error {
	return Failed(&pageapi.Error{Code: pageapi.NotApplicable, Err: refuse.NotApplicable(format, args...)})
}
