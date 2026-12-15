package pageop

import (
	"errors"

	"connectrpc.com/connect"

	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// GitHub is an answer of the GitHub service, or its error with a code.
func GitHub[T any](res *connect.Response[T], err error) (*T, error) {
	if err != nil {
		return nil, &pageapi.Error{Code: gitHubCode(err), Err: err}
	}
	return res.Msg, nil
}

// gitHubCode is what a failure of the GitHub service means to a page. GitHub answers the
// same for what does not exist and what the user may not see.
func gitHubCode(err error) pageapi.ErrorCode {
	if errors.Is(err, gh.ErrNotAuthenticated) {
		return pageapi.Unavailable
	}
	switch connect.CodeOf(err) {
	case connect.CodeInvalidArgument:
		return pageapi.Invalid
	case connect.CodeNotFound, connect.CodePermissionDenied:
		return pageapi.NotFound
	case connect.CodeUnavailable, connect.CodeResourceExhausted, connect.CodeDeadlineExceeded:
		return pageapi.Unavailable
	}
	return pageapi.Failed
}
