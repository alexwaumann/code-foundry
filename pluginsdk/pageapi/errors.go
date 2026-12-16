package pageapi

import "fmt"

// ErrorCode says why a read or a watch failed, for a page that has to decide what to do
// next. It comes beside the message, which is for people and may change. Pages are told to
// treat a code they do not know as Failed, so one can be added.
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
