package project

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"time"
)

// halfMadeWait is the longest that a command waits for another to finish a worktree's entry.
// Git waits as long for packed-refs.lock.
const halfMadeWait = time.Second

// halfMadeEntry is what git says of an entry in .git/worktrees whose files are still being
// written. (The reason it adds is whatever errno was before.)
var halfMadeEntry = regexp.MustCompile(`fatal: failed to read (.+[/\\]commondir)`)

// runListing runs a git command that looks at every worktree of the repository: one that lists,
// adds or removes them, or deletes a branch, which none may have. `git worktree add` makes the
// files of its entry empty and then fills them, and any other that reads one in between dies
// before it has done anything. So it waits until that file is whole, and runs again.
func (g *Git) runListing(ctx context.Context, dir string, args ...string) ([]byte, error) {
	var until time.Time
	for {
		out, err := g.runner.Run(ctx, dir, args...)
		file := halfMade(dir, err)
		if file == "" {
			return out, err
		}
		if until.IsZero() {
			until = time.Now().Add(halfMadeWait)
		}
		if !filled(ctx, file, until) {
			return out, err
		}
	}
}

// halfMade is the file that git died of because another command is writing it, or "".
func halfMade(dir string, err error) string {
	var ge *GitError
	if !errors.As(err, &ge) {
		return ""
	}
	m := halfMadeEntry.FindStringSubmatch(ge.Stderr)
	if m == nil {
		return ""
	}
	if filepath.IsAbs(m[1]) {
		return m[1]
	}
	return filepath.Join(dir, m[1])
}

// filled waits until file has something in it, or is gone with its entry. It is false when that
// does not come about until then: whoever was writing it has died.
func filled(ctx context.Context, file string, until time.Time) bool {
	tick := time.NewTicker(5 * time.Millisecond)
	defer tick.Stop()
	for time.Now().Before(until) {
		if fi, err := os.Stat(file); errors.Is(err, os.ErrNotExist) || err == nil && fi.Size() > 0 {
			return true
		}
		select {
		case <-ctx.Done():
			return false
		case <-tick.C:
		}
	}
	return false
}

// addNewBranch is `git worktree add --no-track -b branch path base`, with base at head. Git makes
// the branch before it looks at the other worktrees, so one that died there left it, and the next
// try is for a branch that is there.
func (g *Git) addNewBranch(ctx context.Context, m *projectMeta, branch, path, base, head string) error {
	_, err := g.runner.Run(ctx, m.Path, "worktree", "add", "--no-track", "-b", branch, path, base)
	file := halfMade(m.Path, err)
	if file == "" {
		return err
	}
	if head == "" || g.revParse(ctx, m.Path, "refs/heads/"+branch) != head {
		return err
	}
	if !filled(ctx, file, time.Now().Add(halfMadeWait)) {
		return err // and git deletes no branch either while that entry is there
	}
	if _, err = g.runListing(ctx, m.Path, "worktree", "add", path, branch); err != nil {
		g.deleteUntouchedBranch(ctx, m, branch, head)
	}
	return err
}
