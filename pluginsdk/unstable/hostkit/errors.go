package hostkit

import (
	"encoding/json"
	"errors"
	"fmt"

	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// JSON-RPC error codes: the standard ones, then the protocol's own. pluginsdk has those that a
// plugin's author meets under the same names, with what they say.
const (
	codeInvalidRequest = -32600 // only a Conn answers it

	CodeMethodNotFound = -32601
	CodeInvalidParams  = -32602
	CodeInternal       = -32603

	CodePermissionDenied     = -32001
	CodeUnavailable          = -32002
	CodeConfirmationRequired = -32003
	CodeNotFound             = -32004
	CodeRateLimited          = -32005
)

// Error is a JSON-RPC error object. It is declared here because a Conn makes and reads it, but
// authors have it as pluginsdk.Error: its fields and methods are part of the module's promise,
// and api/pluginsdk.txt lists them.
type Error struct {
	// Code says what went wrong (CodeNotFound, …).
	Code int `json:"code"`
	// Message says it for people, and may change.
	Message string `json:"message"`
	// Data is more about it as JSON, nil for most codes.
	Data json.RawMessage `json:"data,omitempty"`
}

// Error is the message.
func (e *Error) Error() string { return e.Message }

// NewError returns an *Error with a formatted message.
func NewError(code int, format string, a ...any) *Error {
	return &Error{Code: code, Message: fmt.Sprintf(format, a...)}
}

// ErrorCode returns err's JSON-RPC code: the *Error's, CodeInternal for any other error, 0 for
// nil.
func ErrorCode(err error) int {
	var e *Error
	switch {
	case err == nil:
		return 0
	case errors.As(err, &e):
		return e.Code
	default:
		return CodeInternal
	}
}

// DataErrorData is the data of the JSON-RPC error of a read or a watch that failed.
type DataErrorData struct {
	Code pageapi.ErrorCode `json:"code"`
}

// DataError is the JSON-RPC error of a read or a watch that failed with code: its data has
// the code (DataErrorData).
func DataError(code pageapi.ErrorCode, text string) *Error {
	e := &Error{Code: CodeInternal, Message: text}
	switch code {
	case pageapi.Invalid:
		e.Code = CodeInvalidParams
	case pageapi.NotFound:
		e.Code = CodeNotFound
	case pageapi.Unavailable, pageapi.NotApplicable, pageapi.Timeout, pageapi.TooMany:
		// A backend that tells them apart reads the data's code: not-applicable does not pass.
		e.Code = CodeUnavailable
	}
	e.Data = json.RawMessage(fmt.Sprintf(`{"code":%q}`, string(code)))
	return e
}
