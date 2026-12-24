package commandtest

import (
	"context"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
)

// SetThreadWorkspace is a call of Thread.SetWorkspace.
type SetThreadWorkspace struct {
	ID, Workspace string
}

// SetWorkspace returns Current (default: a CONNECTED thread) with the requested id and
// workspace_id set to the request's workspace as given. No validation: the daemon
// resolves names and refuses a thread that runs in its workspace's folder.
func (s *Thread) SetWorkspace(_ context.Context, id, workspace string) (*v1.Thread, error) {
	if err := s.do(SetThreadWorkspace{id, workspace}); err != nil {
		return nil, err
	}
	cur := s.current(id)
	cur.WorkspaceId = workspace
	return cur, nil
}
