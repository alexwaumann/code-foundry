package api

import (
	"context"
	"errors"
	"log/slog"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/refuse"
	"github.com/alexwaumann/code-foundry/internal/store/ember"
	"github.com/alexwaumann/code-foundry/internal/store/project"
)

// EmberVersions reads the files of saved results, for the window alone: outside the page bridge
// and scoped credentials.
type EmberVersions interface {
	GetVersionFile(context.Context, string, uint32, string) (project.CompareSides, error)
}

func versionError(ctx context.Context, err error) error {
	switch {
	case errors.Is(err, ember.ErrInvalidArgument):
		return connect.NewError(connect.CodeInvalidArgument, err)
	case errors.Is(err, ember.ErrNotFound):
		return connect.NewError(connect.CodeNotFound, err)
	case errors.Is(err, ember.ErrFailedPrecondition):
		return refuse.Connect(connect.CodeFailedPrecondition, err)
	case ctx.Err() != nil:
		return ctx.Err()
	}
	slog.ErrorContext(ctx, "ember: reading a review version", "err", err)
	return connect.NewError(connect.CodeInternal, errors.New("could not read the saved review"))
}

func (h *Ember) GetVersionFile(ctx context.Context, req *connect.Request[v1.GetEmberVersionFileRequest]) (*connect.Response[v1.GetEmberVersionFileResponse], error) {
	d, err := h.store.GetVersionFile(ctx, req.Msg.TaskId, req.Msg.Version, req.Msg.Path)
	if err != nil {
		return nil, versionError(ctx, err)
	}
	return connect.NewResponse(&v1.GetEmberVersionFileResponse{Sides: compareSidesToProto(d)}), nil
}
