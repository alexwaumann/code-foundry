package api

import (
	"context"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/internal/theme"
)

// ShowTheme implements ThreadService: a theme card in the thread's conversation
// (code-foundry theme save from the thread).
func (h *Thread) ShowTheme(ctx context.Context, threadID string, t *v1.ThemeItem) (*v1.ThreadItem, error) {
	card := thread.ThemeCard{File: theme.FromProto(t.GetTheme()), Applied: t.GetApplied(), Previous: t.GetPrevious(),
		PreviousVersion: t.GetPreviousVersion(), PreviousGone: t.GetPreviousGone(), UndoID: t.GetUndoId()}
	it, err := h.store.ShowTheme(ctx, threadID, card)
	if err != nil {
		return nil, threadError(err)
	}
	return itemToProto(it), nil
}
