package threadtest

import (
	"context"
	"fmt"

	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

// Select filters the snapshot like the store, comparing Project and Workspace as ids.
func (f *Fake) Select(_ context.Context, o thread.ListOptions) (thread.Selection, error) {
	f.mu.Lock()
	removed := make([]thread.RemovedThread, 0, len(f.removed))
	for _, r := range f.removed {
		removed = append(removed, r)
	}
	f.mu.Unlock()
	return thread.SelectThreads(f.Snapshot().Threads, removed, o)
}

// Transcript is a page of what Items returns.
func (f *Fake) Transcript(ctx context.Context, id string, q thread.TranscriptQuery) (thread.TranscriptPage, error) {
	s, err := f.Items(ctx, id)
	if err != nil {
		return thread.TranscriptPage{}, err
	}
	return thread.PageOf(s.Items, q)
}

// Item is one of them.
func (f *Fake) Item(ctx context.Context, id, itemID string) (thread.Item, error) {
	s, err := f.Items(ctx, id)
	if err != nil {
		return thread.Item{}, err
	}
	for _, it := range s.Items {
		if it.ID == itemID {
			return it, nil
		}
	}
	return thread.Item{}, fmt.Errorf("%w: %s", thread.ErrItemGone, itemID)
}

// PendingItems are those that wait on the user.
func (f *Fake) PendingItems(ctx context.Context, id string) ([]thread.Item, error) {
	s, err := f.Items(ctx, id)
	return thread.PendingOf(s.Items), err
}
