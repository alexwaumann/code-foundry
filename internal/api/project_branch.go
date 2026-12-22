package api

import (
	"context"
	"fmt"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/internal/store/project"
)

// WithStacked sets what DeleteBranch asks about the open pull requests based on a branch it
// deletes from GitHub, which would close them for good (docs/notes/pr-safety.md); nil asks
// nothing.
func (h *Project) WithStacked(stacked gh.Stacked) *Project {
	h.stacked = stacked
	return h
}

// DeleteBranch deletes a branch no worktree has checked out (project.branch.delete). Before
// origin's copy goes, the open pull requests based on it get the default branch as their base,
// which the branch was just found merged into; when they cannot, nothing is deleted. With force
// they stay as they are, GitHub closes them, and the answer names them if GitHub tells.
func (h *Project) DeleteBranch(ctx context.Context, req *connect.Request[v1.DeleteBranchRequest]) (*connect.Response[v1.DeleteBranchResponse], error) {
	m := req.Msg
	o := project.DeleteBranchOptions{ProjectID: m.GetProjectId(), Branch: m.GetBranch(), Force: m.GetForce(), Remote: m.GetRemote()}
	out := &v1.DeleteBranchResponse{}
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
	for _, n := range moved {
		out.MovedPullRequests, out.MovedTo = append(out.MovedPullRequests, int32(n)), into
	}
	if res.Remote {
		for _, n := range closed {
			out.ClosedPullRequests = append(out.ClosedPullRequests, int32(n))
		}
	}
	return connect.NewResponse(out), nil
}

// stackedTimeout bounds how long a forced delete waits to be told which pull requests it closes.
const stackedTimeout = 10 * time.Second
