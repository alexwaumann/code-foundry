package api

import (
	"context"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
)

// AddProject adds a project to a thread's set.
func (h *Thread) AddProject(ctx context.Context, id, project string) (*v1.Thread, error) {
	s, err := h.store.AddProject(ctx, id, project)
	if err != nil {
		return nil, threadError(err)
	}
	return threadToProto(s), nil
}

// RemoveProject drops a member that is not the cwd's from a thread's set.
func (h *Thread) RemoveProject(ctx context.Context, id, project string) (*v1.Thread, error) {
	s, err := h.store.RemoveProject(ctx, id, project)
	if err != nil {
		return nil, threadError(err)
	}
	return threadToProto(s), nil
}
