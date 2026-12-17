package pageop

import (
	"context"
	"errors"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/publicrecord"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.OneShot(pageapi.ThreadItem, threadItem{d}) })
}

// threadItem is one item of a thread's log, whole.
type threadItem struct{ Deps }

func (threadItem) Normalize(a *pageapi.ThreadItemArgs) error {
	if a.Item == "" {
		return errors.New("name an item with item")
	}
	return needID(&a.ID)
}

func (p threadItem) Read(ctx context.Context, a pageapi.ThreadItemArgs) (pageapi.TranscriptItem, error) {
	it, err := p.Threads.Item(ctx, a.ID, a.Item)
	if errors.Is(err, thread.ErrItemGone) {
		return pageapi.TranscriptItem{}, &pageapi.Error{Code: pageapi.NotFound, Err: err}
	}
	if err != nil {
		return pageapi.TranscriptItem{}, storeError(err)
	}
	return transcriptItem(p.Threads.messages.Item(it), true), nil
}

// transcriptItem is m as a page gets it, whole or at the sizes of a page of the conversation.
func transcriptItem(m *v1.ThreadItem, whole bool) pageapi.TranscriptItem {
	return publicrecord.Item(m, whole)
}
