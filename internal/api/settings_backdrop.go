package api

import (
	"context"
	"errors"

	"connectrpc.com/connect"

	"github.com/alexwaumann/code-foundry/internal/store/backdrop"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// WithBackdrops serves the backdrop images from store; without it they are Unimplemented.
func (h *Settings) WithBackdrops(store backdrop.Service) *Settings {
	h.backdrops = store
	return h
}

var errNoBackdrops = connect.NewError(connect.CodeUnimplemented, errors.New("backdrop images are not available"))

// Backdrops are the pictures the user added as backdrops, oldest first.
func (h *Settings) Backdrops(ctx context.Context) ([]pageapi.Backdrop, error) {
	if h.backdrops == nil {
		return nil, errNoBackdrops
	}
	list, err := h.backdrops.List(ctx)
	if err != nil {
		return nil, backdropError(err)
	}
	out := make([]pageapi.Backdrop, len(list))
	for i, e := range list {
		out[i] = backdropRecord(e)
	}
	return out, nil
}

func backdropRecord(e backdrop.Entry) pageapi.Backdrop {
	return pageapi.Backdrop{Name: e.Name, Size: int(e.Size), Width: int32(e.Width), Height: int32(e.Height), AddedAt: e.Added}
}

// ImportBackdrop copies the PNG, JPEG, WebP or GIF at an absolute path in (at most 24 MiB; the
// type is sniffed) and selects it: appearance.backdrop = custom and appearance.backdrop_file =
// its name. The name comes from the content, so the same picture again keeps one copy.
func (h *Settings) ImportBackdrop(ctx context.Context, path string) (pageapi.Backdrop, error) {
	if h.backdrops == nil {
		return pageapi.Backdrop{}, errNoBackdrops
	}
	e, err := h.backdrops.Import(ctx, path)
	if err != nil {
		return pageapi.Backdrop{}, backdropError(err)
	}
	return backdropRecord(e), nil
}

// RemoveBackdrop deletes a picture. When appearance.backdrop_file names it, that is cleared,
// and a custom backdrop falls back to forest.
func (h *Settings) RemoveBackdrop(ctx context.Context, name string) error {
	if h.backdrops == nil {
		return errNoBackdrops
	}
	if err := h.backdrops.Remove(ctx, name); err != nil {
		return backdropError(err)
	}
	return nil
}

// ReadBackdrop returns a picture's bytes and their sniffed type. Only names directly in the
// folder: one with a separator, or hidden, is InvalidArgument.
func (h *Settings) ReadBackdrop(ctx context.Context, name string) (data []byte, mimeType string, err error) {
	if h.backdrops == nil {
		return nil, "", errNoBackdrops
	}
	data, mimeType, err = h.backdrops.Read(ctx, name)
	if err != nil {
		return nil, "", backdropError(err)
	}
	return data, mimeType, nil
}

// backdropError maps the store's errors; a failed selection is the settings store's.
func backdropError(err error) error {
	switch {
	case errors.Is(err, backdrop.ErrInvalidArgument):
		return connect.NewError(connect.CodeInvalidArgument, err)
	case errors.Is(err, backdrop.ErrNotFound):
		return connect.NewError(connect.CodeNotFound, err)
	default:
		return settingsError(err)
	}
}
