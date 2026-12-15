package gitops

import (
	"path/filepath"

	"github.com/alexwaumann/code-foundry/internal/repolock"
)

// Checkout returns the root of the Git checkout dir is in: the key Git operations queue
// by, so two of them in one checkout take turns whichever directories they were started
// from. Its symlinks are resolved. The nearest repository wins: a nested repository, a
// submodule and a linked worktree are each a checkout of their own. A directory outside
// every repository is its own key.
//
// It walks the filesystem rather than asking the project snapshot, which does not know
// nested repositories and submodules, and rather than git, which would cost every
// request a process.
func Checkout(dir string) string {
	dir = filepath.Clean(dir)
	if real, err := filepath.EvalSymlinks(dir); err == nil {
		dir = real
	}
	if root, _, ok := repolock.Find(dir); ok {
		return root
	}
	return dir
}
