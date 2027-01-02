package api

import (
	"context"
	"fmt"
	"time"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
)

// WithStacked sets what DeleteBranch asks about the open pull requests based on a branch it
// deletes from GitHub, which would close them for good; nil asks nothing.
func (h *Project) WithStacked(stacked gh.Stacked) *Project {
	h.stacked = stacked
	return h
}

// DeleteBranch deletes a branch no worktree has checked out (git.branch.delete). Before
// origin's copy goes, the open pull requests based on it get the default branch as their base,
// which the branch was just found merged into; when they cannot, nothing is deleted. With force
// they stay as they are, GitHub closes them, and the answer names them if GitHub tells.
func (h *Project) DeleteBranch(ctx context.Context, p command.DeleteBranchParams) (*command.DeleteBranchResult, error) {
	o := project.DeleteBranchOptions{ProjectID: p.ProjectID, Branch: p.Branch, Force: p.Force, Remote: p.Remote}
	out := &command.DeleteBranchResult{}
	var moved, closed []int
	into := ""
	if h.stacked != nil {
		o.BeforeOrigin = func(ctx context.Context, b project.OriginBranch) error {
			if o.Force {
				ctx, cancel := context.WithTimeout(ctx, stackedTimeout)
				defer cancel()
				closed, _ = h.stacked.StackedPullRequests(ctx, b.Slug, b.Branch) // only to say so
				return nil
			}
			var left []int
			var err error
			moved, left, err = h.stacked.MoveStackedPullRequests(ctx, b.Slug, b.Branch, b.Into)
			into = b.Into
			if err != nil {
				closes := "the open pull requests based on it"
				if len(left) > 0 {
					closes = gh.Numbers(left)
				}
				return fmt.Errorf("%w: kept branch %s: %w; --force deletes it anyway, and GitHub then closes %s",
					project.ErrFailedPrecondition, b.Branch, err, closes)
			}
			return nil
		}
	}
	res, err := h.changes.DeleteBranch(ctx, o)
	if err != nil {
		if len(moved) > 0 {
			err = fmt.Errorf("%w (moved %s to %s before that)", err, gh.Numbers(moved), into)
		}
		return nil, projectError(err)
	}
	out.LocalDeleted, out.RemoteDeleted = res.Local, res.Remote
	out.LocalCommit, out.RemoteCommit = res.LocalTip, res.RemoteTip
	for _, n := range moved {
		out.MovedPullRequests, out.MovedTo = append(out.MovedPullRequests, int32(n)), into
	}
	if res.Remote {
		for _, n := range closed {
			out.ClosedPullRequests = append(out.ClosedPullRequests, int32(n))
		}
	}
	return out, nil
}

// RestoreBranch makes a deleted branch again at the commits DeleteBranch gave (git.branch.restore,
// the way back of its undo). The pull requests that DeleteBranch moved to the default branch stay
// there.
func (h *Project) RestoreBranch(ctx context.Context, p command.RestoreBranchParams) (*command.RestoreBranchResult, error) {
	res, err := h.changes.RestoreBranch(ctx, project.RestoreBranchOptions{ProjectID: p.ProjectID, Branch: p.Branch, Commit: p.Commit, OriginCommit: p.OriginCommit})
	if err != nil {
		return nil, projectError(err)
	}
	return &command.RestoreBranchResult{Local: res.Local, Remote: res.Remote}, nil
}

// BranchStands is how a branch that git.branch.delete took stands now, beside that delete (its
// undo).
func (h *Project) BranchStands(ctx context.Context, b project.BranchGone) (undo.Where, string) {
	return h.git.BranchStands(ctx, b)
}

// LostCommits counts the commits that deleting a branch would lose (git.branch.delete's
// question).
func (h *Project) LostCommits(ctx context.Context, projectID, branch string, remote bool) (int, error) {
	n, err := h.git.LostCommits(ctx, projectID, branch, remote)
	if err != nil {
		return 0, projectError(err)
	}
	return n, nil
}

// stackedTimeout bounds how long a forced delete waits to be told which pull requests it closes.
const stackedTimeout = 10 * time.Second
