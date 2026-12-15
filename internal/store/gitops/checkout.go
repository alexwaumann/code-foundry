package gitops

import (
	"os"
	"path/filepath"
	"strings"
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
	if root, _, ok := findRepository(dir); ok {
		return root
	}
	return dir
}

// findRepository walks upward from dir to the nearest repository, as git does: a
// directory with a .git directory, or with a .git file pointing to one (a linked
// worktree or a submodule), or a bare repository. gitDir is empty for a .git file that
// cannot be read: git stops there too.
func findRepository(dir string) (root, gitDir string, ok bool) {
	for cur := filepath.Clean(dir); ; cur = filepath.Dir(cur) {
		dotGit := filepath.Join(cur, ".git")
		if fi, err := os.Stat(dotGit); err == nil {
			switch {
			case fi.Mode().IsRegular():
				return cur, readGitFile(dotGit), true
			case fi.IsDir() && exists(dotGit, "HEAD"): // git walks past an empty .git
				return cur, dotGit, true
			}
		}
		// A checkout's own .git looks like a bare repository; it belongs to the checkout.
		if filepath.Base(cur) != ".git" && exists(cur, "HEAD") && exists(cur, "objects") && exists(cur, "refs") {
			return cur, cur, true
		}
		if cur == filepath.Dir(cur) {
			return "", "", false
		}
	}
}

// readGitFile returns the git directory a .git file's "gitdir:" line points to, or "".
func readGitFile(file string) string {
	raw, err := os.ReadFile(file)
	if err != nil {
		return ""
	}
	to, ok := strings.CutPrefix(strings.TrimSpace(string(raw)), "gitdir:")
	if to = strings.TrimSpace(to); !ok || to == "" {
		return ""
	}
	if !filepath.IsAbs(to) {
		to = filepath.Join(filepath.Dir(file), to)
	}
	return filepath.Clean(to)
}

func exists(dir, name string) bool {
	_, err := os.Stat(filepath.Join(dir, name))
	return err == nil
}
