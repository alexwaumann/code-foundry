package api

import (
	"errors"

	"connectrpc.com/connect"

	"github.com/alexwaumann/code-foundry/internal/proxyfetch"
)

// fetchError maps a proxyfetch error to the code a page reads (api/pageFailure.ts):
// InvalidArgument is invalid, DeadlineExceeded timeout, the rest failed.
func fetchError(err error) error {
	var fe *proxyfetch.Error
	if !errors.As(err, &fe) {
		return threadError(err)
	}
	code := connect.CodeUnavailable
	switch fe.Kind {
	case proxyfetch.Invalid:
		code = connect.CodeInvalidArgument
	case proxyfetch.Timeout:
		code = connect.CodeDeadlineExceeded
	case proxyfetch.TooLarge:
		code = connect.CodeResourceExhausted
	}
	return connect.NewError(code, err)
}
