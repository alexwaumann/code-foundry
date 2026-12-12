package api

import (
	"context"
	"errors"
	"log/slog"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/ember"
	"github.com/alexwaumann/code-foundry/internal/store/project"
)

// EmberVersions reads saved comparisons only. The service is on the private
// daemon API, outside the page bridge and scoped credentials.
type EmberVersions interface {
	ListVersions(context.Context, string) ([]ember.Version, error)
	GetVersion(context.Context, string, uint32) (project.WorktreeCompare, error)
	GetVersionFile(context.Context, string, uint32, string) (project.CompareSides, error)
}

func versionError(ctx context.Context, err error) error {
	switch {
	case errors.Is(err, ember.ErrInvalidArgument):
		return connect.NewError(connect.CodeInvalidArgument, err)
	case errors.Is(err, ember.ErrNotFound):
		return connect.NewError(connect.CodeNotFound, err)
	case errors.Is(err, ember.ErrFailedPrecondition):
		return connect.NewError(connect.CodeFailedPrecondition, err)
	case ctx.Err() != nil:
		return ctx.Err()
	}
	slog.ErrorContext(ctx, "ember: reading a review version", "err", err)
	return connect.NewError(connect.CodeInternal, errors.New("could not read the saved review"))
}

func (h *Ember) ListVersions(ctx context.Context, req *connect.Request[v1.ListEmberVersionsRequest]) (*connect.Response[v1.ListEmberVersionsResponse], error) {
	versions, err := h.store.ListVersions(ctx, req.Msg.TaskId)
	if err != nil {
		return nil, versionError(ctx, err)
	}
	out := &v1.ListEmberVersionsResponse{}
	for _, v := range versions {
		out.Versions = append(out.Versions, &v1.EmberVersion{
			TaskId: v.TaskID, Version: v.Version, UpdatedAtMs: v.UpdatedAtMs,
			Title: v.Title, Outcome: v.Outcome, Branch: v.Branch, Warning: v.Warning,
		})
	}
	return connect.NewResponse(out), nil
}

func (h *Ember) GetVersion(ctx context.Context, req *connect.Request[v1.GetEmberVersionRequest]) (*connect.Response[v1.GetEmberVersionResponse], error) {
	list, err := h.store.GetVersion(ctx, req.Msg.TaskId, req.Msg.Version)
	if err != nil {
		return nil, versionError(ctx, err)
	}
	return connect.NewResponse(&v1.GetEmberVersionResponse{Comparison: compareToProto(list)}), nil
}

func (h *Ember) GetVersionFile(ctx context.Context, req *connect.Request[v1.GetEmberVersionFileRequest]) (*connect.Response[v1.GetEmberVersionFileResponse], error) {
	d, err := h.store.GetVersionFile(ctx, req.Msg.TaskId, req.Msg.Version, req.Msg.Path)
	if err != nil {
		return nil, versionError(ctx, err)
	}
	return connect.NewResponse(&v1.GetEmberVersionFileResponse{Sides: compareSidesToProto(d)}), nil
}
