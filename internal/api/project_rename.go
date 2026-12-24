package api

import (
	"context"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
)

// Rename sets a project's display name (project.CheckName's rules).
func (h *Project) Rename(ctx context.Context, id, name string) (*v1.Project, error) {
	r, err := h.projects.Rename(ctx, id, name)
	if err != nil {
		return nil, projectError(err)
	}
	return projectToProto(r), nil
}
