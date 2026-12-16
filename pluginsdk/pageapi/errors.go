package pageapi

import "fmt"

// ErrorCode says why a read or a watch failed, for a page that has to decide what to do
// next. It comes beside the message, which is for people and may change. Pages are told to
// treat a code they do not know as Failed, so one can be added.
//
// A code also decides what becomes of the value that a watch had before (KeepsValue).
type ErrorCode string

const (
	// Invalid: the arguments cannot be right. The same call fails again.
	Invalid ErrorCode = "invalid"
	// NotFound: there is nothing there, or the user may not see it.
	NotFound ErrorCode = "not-found"
	// Changed: what the arguments pin, such as a commit, is no longer current. Read it again
	// and start over.
	Changed ErrorCode = "changed"
	// Unavailable: it cannot be read now: offline, signed out, rate limited, too slow or
	// asked for too often. A watch tries again by itself, at the next change or after about
	// a minute.
	Unavailable ErrorCode = "unavailable"
	// TooLarge: the result is over the host's limit, or over that of the service behind it.
	TooLarge ErrorCode = "too-large"
	// TooMany: the page, the plugin's backend or the thread at the command line already has as
	// many watches as it may. This one has not started and does not by itself: watch again once
	// others have ended.
	TooMany ErrorCode = "too-many"
	// Failed: anything else.
	Failed ErrorCode = "failed"
)

// ErrorCodes are all of them.
var ErrorCodes = []ErrorCode{Invalid, NotFound, Changed, Unavailable, TooLarge, TooMany, Failed}

// KeepsValue reports what a watch that fails with c still shows: the last value that was read,
// beside the error, or nothing. This is the one place that decides it, for whoever watches.
//
// The value goes if the failure is an answer about it: there is none (NotFound, which is also
// what somebody gets who may not see it any more), the arguments name none (Invalid), it is of
// something that is no longer current (Changed), or it is a new one that cannot be delivered, so
// that the one from before is known to be wrong (TooLarge). It goes as well if nobody follows it
// (TooMany). It then stays away, whatever else fails, until something is read again.
//
// It stays if there was no answer (Unavailable, Failed): nothing says that it is another one.
func (c ErrorCode) KeepsValue() bool {
	switch c {
	case Invalid, NotFound, Changed, TooLarge, TooMany:
		return false
	}
	return true // Unavailable, Failed, and a later one, which is treated as Failed
}

// Error is a provider's error with the code the page gets. Its text is the error's alone.
type Error struct {
	Code ErrorCode
	Err  error
}

func (e *Error) Error() string { return e.Err.Error() }
func (e *Error) Unwrap() error { return e.Err }

// Errorf is fmt.Errorf with a code.
func Errorf(code ErrorCode, format string, args ...any) error {
	return &Error{Code: code, Err: fmt.Errorf(format, args...)}
}
