package project

import (
	"context"
	"strings"
)

// CheckoutBranch reads the branch now, even between a checkout change and
// the next status refresh. A detached HEAD has no branch.
func (g *Git) CheckoutBranch(ctx context.Context, projectID, path string) (string, error) {
	_, _, dir, err := g.gitWorktree(projectID, path)
	if err != nil {
		return "", err
	}
	// Git would otherwise walk up into a containing repository if this
	// checkout disappeared between a status refresh and this read.
	if !hasDotGit(dir) {
		return "", errNoWorktree(dir, projectID)
	}
	out, err := g.runner.Run(guarded(ctx), dir, "symbolic-ref", "--quiet", "HEAD")
	if isExit(err, 1) {
		return "", nil
	}
	return strings.TrimPrefix(string(trimNL(out)), "refs/heads/"), err
}
