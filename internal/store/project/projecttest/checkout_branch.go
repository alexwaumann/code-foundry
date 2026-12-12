package projecttest

import (
	"context"

	"github.com/alexwaumann/code-foundry/internal/store/project"
)

func (f *Fake) CheckoutBranch(_ context.Context, projectID, path string) (string, error) {
	w, ok := f.Snapshot().Worktree(projectID, path)
	if !ok {
		return "", project.ErrNotFound
	}
	return w.Branch, nil
}
