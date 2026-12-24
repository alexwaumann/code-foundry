package api

import (
	"context"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
)

// SetWorkspace sets or clears a thread's workspace reference. The store resolves the
// workspace and validates.
func (h *Thread) SetWorkspace(ctx context.Context, id, workspace string) (*v1.Thread, error) {
	s, err := h.store.SetWorkspace(ctx, id, workspace)
	if err != nil {
		return nil, threadError(err)
	}
	return threadToProto(s), nil
}
