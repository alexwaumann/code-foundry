package api

import (
	"context"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

// Move takes a thread without a project into a project or a
// workspace.
func (h *Thread) Move(ctx context.Context, p command.MoveThreadParams) (*command.MoveThreadResult, error) {
	o := thread.MoveOptions{ProjectID: p.ProjectID, WorktreePath: p.WorktreePath, WorkspaceID: p.WorkspaceID, CheckoutMode: p.CheckoutMode}
	if nw := p.NewWorktree; nw != nil {
		o.NewWorktree = &thread.NewWorktree{BaseRef: nw.GetBaseRef(), Branch: nw.GetBranch(), BaseFromOrigin: optionalBool(nw.BaseFromOrigin)}
	}
	var report thread.CreateReport
	o.Report = &report
	s, err := h.store.Move(ctx, p.ID, o)
	if err != nil {
		return nil, threadError(err)
	}
	return &command.MoveThreadResult{
		Thread: threadToProto(s), MadeWorktree: report.MadeWorktree, MadeBranch: report.MadeBranch,
		ExistingWorktree: report.ExistingWorktree, SharedWith: report.SharedWith, Hints: h.store.CheckoutHints(s),
	}, nil
}

// moveToProto is Thread.pending_move; nil when no move is under way.
func moveToProto(t *thread.MoveTarget) *v1.ThreadMove {
	if t == nil {
		return nil
	}
	return &v1.ThreadMove{ProjectId: t.ProjectID, WorkspaceId: t.WorkspaceID, WorktreePath: t.Path, Branch: t.Branch}
}
