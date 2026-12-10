package fsx

import (
	"path/filepath"
	"strings"
)

// gitDirName is the name of a repository's own folder, and of a linked worktree's file
// that points to it.
const gitDirName = ".git"

// inGitDir reports whether the absolute path p is a repository's .git or lies under one,
// at any depth: a name ".git" anywhere in it, in any case (APFS folds case by default, so
// .GIT is the same folder). A file write never lands there: hooks run code and config
// can, so a write there is a way to run anything the next time git does.
func inGitDir(p string) bool {
	for _, name := range strings.Split(filepath.Clean(p), string(filepath.Separator)) {
		if strings.EqualFold(name, gitDirName) {
			return true
		}
	}
	return false
}
