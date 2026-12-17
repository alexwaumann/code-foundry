package pageop

import (
	"context"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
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
	res, err := answer(b.Settings.ListBackdrops(ctx, connect.NewRequest(&v1.ListBackdropsRequest{})))
	if err != nil {
		return pageapi.Backdrops{}, err
	}
	out := pageapi.Backdrops{Backdrops: make([]pageapi.Backdrop, len(res.GetBackdrops()))}
	for i, m := range res.GetBackdrops() {
		out.Backdrops[i] = pageapi.Backdrop{Name: m.GetName(), Size: int(m.GetSize()), Width: m.GetWidth(), Height: m.GetHeight(), AddedAt: timeOf(m.GetAddedAt())}
	}
	return out, nil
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
	res, err := answer(b.Settings.ReadBackdrop(ctx, connect.NewRequest(&v1.ReadBackdropRequest{Name: a.Name})))
	if err != nil {
		return out, err
	}
	data := res.GetData()
	from := int(a.Offset)
	if from > len(data) {
		return out, pageapi.Errorf(pageapi.Invalid, "the picture has only %d bytes", len(data))
	}
	to := min(from+backdropPart, len(data))
	out = pageapi.BackdropPart{FileContents: pageapi.FileContents{MIME: res.GetMimeType(), Contents: data[from:to]}, Size: int32(len(data))}
	if to < len(data) {
		out.Next = int32(to)
	}
	return out, nil
}
