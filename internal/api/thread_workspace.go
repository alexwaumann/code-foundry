package api

import (
	"context"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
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

// Stands is how a part of an undo of a change of a thread's settings stands now.
func (h *Thread) Stands(c thread.Change) (undo.Where, string) { return h.store.Stands(c) }

// WorkspaceName is the name of workspace ref (an id or a name); ref when it is not known.
func (h *Thread) WorkspaceName(ref string) string { return h.store.WorkspaceName(ref) }

// StandsArchived is how a thread's part of an archive's undo stands now.
func (h *Thread) StandsArchived(a thread.Archived) (undo.Where, string) {
	return h.store.StandsArchived(a)
}

// FinishArchived ends an archive's undo, unused, for a's thread: its worktree cleanup runs.
func (h *Thread) FinishArchived(a thread.Archived) { h.store.FinishArchived(a) }

// StandsReminded is how a thread's part of a snooze's or a pin's undo stands now.
func (h *Thread) StandsReminded(r thread.Reminded) (undo.Where, string) {
	return h.store.StandsReminded(r)
}
