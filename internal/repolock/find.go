package repolock

import (
	"os"
	"path/filepath"
	"strings"
	"syscall"
)

// repoID identifies a repository: its common Git directory, as the disk knows it, so it
// does not matter which checkout, symlink or spelling led there. Two clones of one origin
// are two.
type repoID struct {
	dev uint64
	ino uint64
}

// identify returns the repository dir is in.
func identify(dir string) (repoID, bool) {
	if real, err := filepath.EvalSymlinks(dir); err == nil {
		dir = real // git starts from where it is, not from how it was told to get there
	}
	_, gitDir, ok := Find(dir)
	if !ok || gitDir == "" {
		return repoID{}, false
	}
	common := gitDir
	// A linked worktree's Git directory names the common one, usually as "../..".
	if raw, err := os.ReadFile(filepath.Join(gitDir, "commondir")); err == nil {
		common = strings.TrimSpace(string(raw))
		if !filepath.IsAbs(common) {
			common = filepath.Join(gitDir, common)
		}
	}
	fi, err := os.Stat(common)
	if err != nil {
		return repoID{}, false
	}
	st, ok := fi.Sys().(*syscall.Stat_t)
	if !ok {
		return repoID{}, false
	}
	return repoID{dev: uint64(st.Dev), ino: st.Ino}, true
}

// Same reports whether a and b are in one repository, in whichever of its checkouts, or
// neither is in any.
func Same(a, b string) bool {
	ra, _ := identify(a)
	rb, _ := identify(b)
	return ra == rb
}

// Find walks upward from dir to the nearest repository, as git does: a directory with a
// .git directory, or with a .git file pointing to one (a linked worktree or a submodule),
// or a bare repository. gitDir is empty for a .git file that cannot be read: git stops
// there too.
func Find(dir string) (root, gitDir string, ok bool) {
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
