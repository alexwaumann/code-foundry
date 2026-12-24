package api

import (
	"context"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
)

// SetIncludeIgnored replaces a project's include patterns (project.CleanIncludes' rules).
func (h *Project) SetIncludeIgnored(ctx context.Context, id string, patterns []string) (*v1.Project, error) {
	r, err := h.projects.SetIncludeIgnored(ctx, id, patterns)
	if err != nil {
		return nil, projectError(err)
	}
	return projectToProto(r), nil
}
