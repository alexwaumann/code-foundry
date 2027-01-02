package project

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
)

// errNoProject is the NotFound for an unknown project id. The CLI and the GUI strip the
// code's words ("not found: "), so the rest must read as a sentence on its own:
// `no project "nope"`, not a bare `project "nope"`.
func errNoProject(id string) error {
	return fmt.Errorf("%w: no project %q", ErrNotFound, id)
}

// errNoWorktree is the NotFound for a worktree path the project does not have; project
// is its name where at hand, else its id.
func errNoWorktree(path, project string) error {
	return fmt.Errorf("%w: no worktree %q in project %s", ErrNotFound, path, project)
}

// requireFolder refuses a git call in a project whose folder is gone (moved, renamed or
// deleted outside the app): git would fail in the missing directory, and a branch-name
// check read that as "invalid branch name". Other stat errors fall through to git.
func requireFolder(m *projectMeta) error {
	if _, err := os.Stat(m.Path); errors.Is(err, fs.ErrNotExist) {
		return fmt.Errorf("%w: %s's folder is gone (%s); move it back, or tell the project where it is now (project locate --path)",
			ErrFailedPrecondition, m.Name, m.Path)
	}
	return nil
}
