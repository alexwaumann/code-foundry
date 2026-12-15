package gitops

import (
	"os"
	"path/filepath"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/repolock"
)

// readHeadBranch reads the current branch directly from the git directory's HEAD file
// without spawning a git subprocess. It supports normal repositories (.git directory),
// linked worktrees and submodules (.git file with "gitdir: ..."), and subdirectories
// of a worktree.
//
// Return values:
//   - (branch, true, true): HEAD is a symbolic ref to refs/heads/<branch>
//   - ("", false, true): HEAD is detached at a commit SHA
//   - ("", false, false): .git/HEAD could not be resolved directly (e.g., not a git
//     repository, reftable backend, or unexpected format); callers should fall back to git.
func readHeadBranch(dir string) (branch string, attached bool, ok bool) {
	_, gitDir, found := repolock.Find(dir)
	if !found || gitDir == "" {
		return "", false, false
	}
	b, err := os.ReadFile(filepath.Join(gitDir, "HEAD"))
	if err != nil {
		return "", false, false
	}
	return parseHeadFile(string(b))
}

// parseHeadFile parses the content of a git HEAD file.
func parseHeadFile(content string) (branch string, attached bool, ok bool) {
	line := strings.TrimSpace(content)
	if ref, isRef := strings.CutPrefix(line, "ref:"); isRef {
		ref = strings.TrimSpace(ref)
		b, isBranch := strings.CutPrefix(ref, "refs/heads/")
		if !isBranch || b == "" || b == ".invalid" {
			// ".invalid" is git's reftable placeholder; fall back to git symbolic-ref.
			return "", false, false
		}
		return b, true, true
	}
	if isCommitSHA(line) {
		return "", false, true
	}
	return "", false, false
}

// isCommitSHA reports whether s is a 40-char (SHA-1) or 64-char (SHA-256) hex commit ID.
func isCommitSHA(s string) bool {
	if len(s) != 40 && len(s) != 64 {
		return false
	}
	for i := range len(s) {
		c := s[i]
		if !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F')) {
			return false
		}
	}
	return true
}
