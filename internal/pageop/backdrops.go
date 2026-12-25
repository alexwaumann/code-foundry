package pageop

import (
	"context"

	"github.com/alexwaumann/code-foundry/internal/store/backdrop"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.BackdropList, backdropList{d}) })
	provide(func(d Deps) plugin.Provider { return plugin.OneShot(pageapi.BackdropRead, backdropRead{d}) })
}

// backdropList is the pictures the user added.
type backdropList struct{ Deps }

func (backdropList) Normalize(*pageapi.None) error { return nil }

func (b backdropList) Read(ctx context.Context, _ pageapi.None) (pageapi.Backdrops, error) {
	list, err := b.Settings.Backdrops(ctx)
	if err != nil {
		return pageapi.Backdrops{}, &pageapi.Error{Code: failure(err), Err: err}
	}
	return pageapi.Backdrops{Items: list}, nil
}

func (b backdropList) Changes(pageapi.None) []plugin.Change {
	return []plugin.Change{plugin.On[backdrop.Changed](b.Bus, nil)}
}

// backdropPart is how much of a picture one read gives. As base64 it is a third more, which
// has to stay below what a page may get at once.
const backdropPart = 1 << 20

// backdropRead is a part of one of them.
type backdropRead struct{ Deps }

func (backdropRead) Normalize(*pageapi.BackdropReadArgs) error { return nil }

func (b backdropRead) Read(ctx context.Context, a pageapi.BackdropReadArgs) (out pageapi.BackdropPart, err error) {
	data, mimeType, err := b.Settings.ReadBackdrop(ctx, a.Name)
	if err != nil {
		return out, &pageapi.Error{Code: failure(err), Err: err}
	}
	from := int(a.Offset)
	if from > len(data) {
		return out, pageapi.Errorf(pageapi.Invalid, "the picture has only %d bytes", len(data))
	}
	to := min(from+backdropPart, len(data))
	out = pageapi.BackdropPart{FileContents: pageapi.FileContents{MIME: mimeType, Contents: data[from:to]}, Size: int32(len(data))}
	if to < len(data) {
		out.Next = int32(to)
	}
	return out, nil
}
