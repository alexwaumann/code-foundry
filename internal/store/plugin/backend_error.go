package plugin

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/alexwaumann/code-foundry/internal/refuse"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
	"github.com/alexwaumann/code-foundry/pluginsdk/unstable/hostkit"
)

// backendError is err, a plugin backend's answer to a call of the app's (an action, a
// companion, a resource), as this store's refusal with the code that the answer says: its
// data's (hostkit.DataError), unavailable for CodeUnavailable, else failed. The failure is the
// backend's own, so it does not read as not-applicable, as a refusal of the app's that says
// nothing does (internal/refuse). A code that err has already is kept.
func backendError(err error) error {
	if errors.As(err, new(*pageapi.Error)) || errors.Is(err, context.DeadlineExceeded) || errors.Is(err, ErrClosed) || errors.Is(err, ErrUnavailable) {
		return fmt.Errorf("%w: %w", ErrFailedPrecondition, err)
	}
	if _, ok := refuse.Code(err); ok {
		return fmt.Errorf("%w: %w", ErrFailedPrecondition, err)
	}
	code := pageapi.Failed
	if e := (*hostkit.Error)(nil); errors.As(err, &e) {
		var d hostkit.DataErrorData
		switch {
		case len(e.Data) > 0 && json.Unmarshal(e.Data, &d) == nil && d.Code != "":
			code = d.Code
		case e.Code == hostkit.CodeUnavailable:
			code = pageapi.Unavailable
		}
	}
	return fmt.Errorf("%w: %w", ErrFailedPrecondition, &pageapi.Error{Code: code, Err: err})
}
