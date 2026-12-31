package pluginsdk

import "github.com/alexwaumann/code-foundry/pluginsdk/unstable/hostkit"

// Codes of the errors between the host and a plugin (Error.Code): what a call of Host fails with,
// and what a handler may answer. ErrorCode reads one from an error.
const (
	// CodeMethodNotFound: this host or plugin does not support the method (yet).
	CodeMethodNotFound = hostkit.CodeMethodNotFound
	// CodeInvalidParams: the call's values are wrong; the message says which.
	CodeInvalidParams = hostkit.CodeInvalidParams
	// CodeInternal: anything that has no code of its own, also what a handler's plain error gets.
	CodeInternal = hostkit.CodeInternal
	// CodePermissionDenied: not the plugin's to do (another plugin's secret, a plugin
	// management command).
	CodePermissionDenied = hostkit.CodePermissionDenied
	// CodeUnavailable: the command is not available in that context (its message says why).
	CodeUnavailable = hostkit.CodeUnavailable
	// CodeConfirmationRequired: the command asks the user first; Error.Data is {"message": …},
	// the question, with "detail", the text under it, when it has one, and "args" when only
	// those arguments answer the question (InvokeParams.Confirm).
	CodeConfirmationRequired = hostkit.CodeConfirmationRequired
	// CodeNotFound: what the call names does not exist (any more).
	CodeNotFound = hostkit.CodeNotFound
	// CodeRateLimited: too many calls at once or in a short time; the same call can work later.
	CodeRateLimited = hostkit.CodeRateLimited
)

// Error is an error with a code, as it goes between the host and a plugin. A handler returns one
// (or wraps one with %w) to choose the Code that the caller gets; any other error becomes
// CodeInternal. The Message sent is the returned error's whole text. Data is JSON that some
// errors add (CodeConfirmationRequired says what is in it).
type Error = hostkit.Error

// NewError returns an *Error with a formatted message.
func NewError(code int, format string, a ...any) *Error { return hostkit.NewError(code, format, a...) }

// ErrorCode returns err's code (CodeNotFound, …): the *Error's, CodeInternal for any other error,
// 0 for nil.
func ErrorCode(err error) int { return hostkit.ErrorCode(err) }

// What a call of Host fails with when it did not reach the host. Test for them with errors.Is.
var (
	// ErrClosed: the connection to the host is closed, or closed during the call. The plugin is
	// being stopped.
	ErrClosed = hostkit.ErrClosed
	// ErrQueueFull: the host does not read what the plugin sends, and too much is waiting.
	ErrQueueFull = hostkit.ErrQueueFull
	// ErrTooLong: the message is longer than a line may be (4 MiB).
	ErrTooLong = hostkit.ErrTooLong
)
