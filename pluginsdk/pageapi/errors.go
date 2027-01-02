package pageapi

import "fmt"

// ErrorCode says why a call of a page failed, whichever call it was: a read, a watch, an action,
// a command or a request of a page's own. It is for a page that has to decide what to do next,
// and comes beside the message, which is for people and may change. Pages are told to treat a
// code they do not know as Failed, so one can be added. A failed call of the command line with
// --json has the same codes.
//
// A code also decides what becomes of the value that a watch had before (KeepsValue).
type ErrorCode string

const (
	// Invalid: the name or the arguments cannot be right. The same call fails again.
	Invalid ErrorCode = "invalid"
	// NotFound: there is nothing there, or the user may not see it.
	NotFound ErrorCode = "not-found"
	// Changed: what the arguments pin, such as a commit, is no longer current. Read it again
	// and start over.
	Changed ErrorCode = "changed"
	// Unavailable: it cannot be done now, for a reason that may pass while the call stays the
	// same: no window to ask in, offline, signed out, rate limited, asked for too often, a plugin
	// that does not run, or something under way that ends, such as a thread that is starting. A
	// watch tries again by itself, at the next change or after about a minute.
	Unavailable ErrorCode = "unavailable"
	// NotApplicable: the call is well formed, but it does not apply to what it names or to the
	// context it comes from, as they are now: a folder without git, a project that has an origin
	// already, no thread on screen, or a caller that may not do it, such as a thread that asks
	// for what is the user's to start. The same call fails the same way until that changes, so
	// nothing tries it again by itself; the message says why.
	NotApplicable ErrorCode = "not-applicable"
	// Timeout: there was no answer in time. A watch tries again by itself. What an action
	// started may still happen.
	Timeout ErrorCode = "timeout"
	// Running: the call ended before what the action started, which goes on to its end by
	// itself, such as a push or a merge. The message names the read that shows how it ends. Do
	// not call it again to make sure.
	Running ErrorCode = "running"
	// TooLarge: the result is over the host's limit, or over that of the service behind it.
	TooLarge ErrorCode = "too-large"
	// TooMany: the page, the plugin's backend or the thread at the command line already has as
	// many watches or waiting calls as it may. This one has not started and does not by itself:
	// call again once others have ended.
	TooMany ErrorCode = "too-many"
	// Cancelled: the call came to nothing, with nothing to tell the user: the page ended it
	// itself, or the app's dialog that it waited for closed because what it asked about went, or
	// was done by another run, while it showed. The message says which.
	Cancelled ErrorCode = "cancelled"
	// Declined: the user was asked and said no. Do not ask again by yourself.
	Declined ErrorCode = "declined"
	// ConfirmationRequired: the command asks the user first, and nobody was there to answer.
	// Nothing was done. Only the command line gets it (exit code 3): a page's user is asked.
	ConfirmationRequired ErrorCode = "confirmation-required"
	// Gesture: the call changes something, and only a recent click or key press in the page lets
	// it do so.
	Gesture ErrorCode = "gesture"
	// Untrusted: the user does not trust the page, or does not any more.
	Untrusted ErrorCode = "untrusted"
	// Failed: anything else.
	Failed ErrorCode = "failed"
)

// ErrorCodes are all the codes there are in this version.
func ErrorCodes() []ErrorCode {
	return []ErrorCode{Invalid, NotFound, Changed, Unavailable, NotApplicable, Timeout, Running, TooLarge, TooMany, Cancelled, Declined, ConfirmationRequired, Gesture, Untrusted, Failed}
}

// Values are the codes of this version, for a result that carries one (UndoRefusal.Code). A page
// treats a code it does not know as Failed.
func (ErrorCode) Values() []string {
	var out []string
	for _, c := range ErrorCodes() {
		out = append(out, string(c))
	}
	return out
}

// KeepsValue reports what a watch that fails with c still shows: the last value that was read,
// beside the error, or nothing. This is the one place that decides it, for whoever watches.
//
// The value goes if the failure is an answer about it: there is none (NotFound, which is also
// what somebody gets who may not see it any more), the arguments name none (Invalid), there is
// none for what they name as that is now (NotApplicable), it is of something that is no longer
// current (Changed), or it is a new one that cannot be delivered, so that the one from before
// is known to be wrong (TooLarge). It goes as well if nobody follows it
// (TooMany) or the page may not see it (Untrusted). It then stays away, whatever else fails,
// until something is read again.
//
// It stays if there was no answer (Unavailable, Timeout, Failed, and the codes that only calls
// other than a read get): nothing says that it is another one.
func (c ErrorCode) KeepsValue() bool {
	switch c {
	case Invalid, NotFound, NotApplicable, Changed, TooLarge, TooMany, Untrusted:
		return false
	}
	return true // a later one is treated as Failed
}

// Retried reports whether whoever follows a value that fails with c asks for it again: there was
// no answer, and the next call may get one. Outside the promise: only the app uses it.
func (c ErrorCode) Retried() bool { return c == Unavailable || c == Timeout }

// Error is a provider's error with the code the page gets. Its text is the error's alone.
type Error struct {
	Code ErrorCode
	Err  error
}

// Error is the text of Err.
func (e *Error) Error() string { return e.Err.Error() }

// Unwrap is Err.
func (e *Error) Unwrap() error { return e.Err }

// Errorf is fmt.Errorf with a code.
func Errorf(code ErrorCode, format string, args ...any) error {
	return &Error{Code: code, Err: fmt.Errorf(format, args...)}
}
