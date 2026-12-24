package api

import (
	"context"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
)

// CancelMessage takes back the user's message Claude has not read
// (internal/store/thread cancel.go).
func (h *Thread) CancelMessage(ctx context.Context, threadID, itemID string) (*v1.ThreadItem, error) {
	it, err := h.store.CancelMessage(ctx, threadID, itemID)
	if err != nil {
		return nil, threadError(err)
	}
	return itemToProto(it), nil
}

// ResendMessage sends a not sent message again (internal/store/thread cancel.go).
func (h *Thread) ResendMessage(ctx context.Context, threadID, itemID string) (*command.ResendThreadMessageResult, error) {
	it, gone, err := h.store.ResendMessage(ctx, threadID, itemID)
	if err != nil {
		return nil, threadError(err)
	}
	return &command.ResendThreadMessageResult{Item: itemToProto(it), GoneAttachments: gone}, nil
}
