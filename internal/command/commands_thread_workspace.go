package command

import (
	"context"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
)

// WorkspaceRefBackend backs thread.edit --workspace.
type WorkspaceRefBackend interface {
	SetWorkspace(ctx context.Context, id, workspace string) (*v1.Thread, error)
}
