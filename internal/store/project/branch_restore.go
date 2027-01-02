package project

import (
	"context"
	"errors"
	"fmt"
	"strconv"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/refuse"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
)

// RestoreBranch is the way back from DeleteBranch: a branch deleted by mistake is made again at
// the commit it was on, which DeleteBranch gave (DeleteBranchResult.LocalTip, RemoteTip) and its
// undo recorded (BranchGone).

// RestoreBranchOptions configures GitChanges.RestoreBranch.
type RestoreBranchOptions struct {
	ProjectID string
	Branch    string
	// Commit makes the local branch again at this commit; "" leaves the local side alone.
	Commit string
	// OriginCommit makes origin's branch again at this commit, with a push; "" leaves origin
	// alone.
	OriginCommit string
}

// RestoreBranchResult says where RestoreBranch made the branch again.
type RestoreBranchResult struct {
	Local, Remote bool
}

// OriginRestoreTimeout bounds what RestoreBranch asks of origin: whether it has the branch, then
// the push that makes it there.
const OriginRestoreTimeout = 2 * fetchTimeout

// RestoreBranch implements GitChanges. A branch of that name that exists again, here or on
// origin, is ErrFailedPrecondition and undo.ErrMoved (the undo found it changed) before anything
// changes; a commit that git does not have any more is ErrFailedPrecondition. Origin goes first,
// since it is the side that may refuse; the push is leased on the branch not being there, so one
// made there meanwhile is not overwritten.
func (g *Git) RestoreBranch(ctx context.Context, o RestoreBranchOptions) (RestoreBranchResult, error) {
	var res RestoreBranchResult
	st := g.project(o.ProjectID)
	if st == nil {
		return res, errNoProject(o.ProjectID)
	}
	m := st.meta.Load()
	if err := requireGit(m); err != nil {
		return res, err
	}
	if err := requireFolder(m); err != nil {
		return res, err
	}
	if err := g.checkBranchName(ctx, m, o.Branch); err != nil {
		return res, err
	}
	if o.Commit == "" && o.OriginCommit == "" {
		return res, fmt.Errorf("%w: give the commit to make %s again at, here or on origin", ErrInvalidArgument, o.Branch)
	}
	defer g.settleRefs(ctx, m.ID)
	commit, originCommit := "", ""
	for _, c := range []struct {
		given string
		to    *string
	}{{o.Commit, &commit}, {o.OriginCommit, &originCommit}} {
		if c.given == "" {
			continue
		}
		if strings.HasPrefix(c.given, "-") {
			return res, fmt.Errorf("%w: invalid commit %q", ErrInvalidArgument, c.given)
		}
		if *c.to = g.revParse(ctx, m.Path, c.given); *c.to == "" {
			return res, fmt.Errorf("%w: %s has no commit %s any more; nothing changed", ErrFailedPrecondition, m.Name, c.given)
		}
	}
	if commit != "" && g.refExists(ctx, m.Path, "refs/heads/"+o.Branch) {
		return res, fmt.Errorf("%w: %w: %s exists again here; nothing changed", ErrFailedPrecondition, undo.ErrMoved, o.Branch)
	}
	if originCommit != "" {
		if err := g.requireNoOriginBranch(ctx, m, o.Branch); err != nil {
			return res, err
		}
		if err := g.pushRestored(ctx, m, o.Branch, originCommit); err != nil {
			return res, err
		}
		res.Remote = true
		g.log.Info("branch restored on origin", "project", m.ID, "branch", o.Branch, "tip", originCommit)
	}
	if commit != "" {
		if _, err := g.runner.Run(ctx, m.Path, "branch", "--no-track", o.Branch, commit); err != nil {
			if res.Remote {
				return res, fmt.Errorf("%w: made %s again on origin, not here: %w", ErrFailedPrecondition, o.Branch, err)
			}
			return res, fmt.Errorf("%w: %w", ErrFailedPrecondition, err)
		}
		res.Local = true
		g.log.Info("branch restored", "project", m.ID, "branch", o.Branch, "tip", commit)
	}
	return res, nil
}

// requireNoOriginBranch is nil when origin has no branch of that name, asked now: a push of the
// commit it is at already would pass the lease and change nothing there, while the local side
// would still be made.
func (g *Git) requireNoOriginBranch(ctx context.Context, m *projectMeta, branch string) error {
	ctx, cancel := context.WithTimeout(ctx, fetchTimeout)
	defer cancel()
	out, err := g.runner.Run(ctx, m.Path, "ls-remote", "--heads", "origin", "refs/heads/"+branch)
	switch {
	case err != nil:
		return refuse.Passing("%w: could not read origin's branches; nothing changed: %w", ErrFailedPrecondition, err)
	case len(trimNL(out)) > 0:
		return fmt.Errorf("%w: %w: %s exists again on origin; nothing changed", ErrFailedPrecondition, undo.ErrMoved, branch)
	}
	return nil
}

// pushRestored makes origin's branch at commit, when origin has no branch of that name: a push
// leased on its absence (an empty expected value), which git refuses when one is there.
func (g *Git) pushRestored(ctx context.Context, m *projectMeta, branch, commit string) error {
	ctx, cancel := context.WithTimeout(ctx, fetchTimeout)
	defer cancel()
	ref := "refs/heads/" + branch
	_, err := g.runner.Run(ctx, m.Path, "push", "--force-with-lease="+ref+":", "origin", commit+":"+ref)
	var ge *GitError
	switch {
	case err == nil:
		return nil
	case errors.As(err, &ge) && (strings.Contains(ge.Stderr, "stale info") || strings.Contains(ge.Stderr, "already exists")):
		return fmt.Errorf("%w: %w: %s exists again on origin; nothing changed", ErrFailedPrecondition, undo.ErrMoved, branch)
	default:
		return refuse.Passing("%w: could not push %s to origin; nothing changed: %w", ErrFailedPrecondition, branch, err)
	}
}

// LostCommits implements GitReader: how many commits deleting branch would lose, those on it
// (with remote, on origin's copy too, as last fetched) that no other branch, remote branch or
// tag has. It reads what is here and fetches nothing, so the question before a delete can say it
// at once. Neither branch there is ErrNotFound.
func (g *Git) LostCommits(ctx context.Context, projectID, branch string, remote bool) (int, error) {
	st := g.project(projectID)
	if st == nil {
		return 0, errNoProject(projectID)
	}
	m := st.meta.Load()
	if err := requireGit(m); err != nil {
		return 0, err
	}
	if err := g.checkBranchName(ctx, m, branch); err != nil {
		return 0, err
	}
	var tips []string
	if tip := g.revParse(ctx, m.Path, "refs/heads/"+branch); tip != "" {
		tips = append(tips, tip)
	}
	if remote {
		if tip := g.revParse(ctx, m.Path, "refs/remotes/origin/"+branch); tip != "" {
			tips = append(tips, tip)
		}
	}
	if len(tips) == 0 {
		return 0, fmt.Errorf("%w: no branch %s in %s", ErrNotFound, branch, m.Name)
	}
	// Each --exclude holds for the --branches or --remotes after it.
	args := append([]string{"rev-list", "--count"}, tips...)
	args = append(args, "--not", "--exclude="+branch, "--branches")
	if remote {
		args = append(args, "--exclude=origin/"+branch)
	}
	args = append(args, "--remotes", "--tags")
	out, err := g.runner.Run(ctx, m.Path, args...)
	if err != nil {
		return 0, fmt.Errorf("project: count the commits on %s: %w", branch, err)
	}
	n, err := strconv.Atoi(string(trimNL(out)))
	if err != nil {
		return 0, fmt.Errorf("rev-list --count: %w", err)
	}
	return n, nil
}
