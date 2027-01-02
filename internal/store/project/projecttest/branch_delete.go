package projecttest

import (
	"context"
	"fmt"
	"slices"

	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
)

// DeleteBranch implements project.GitChanges: it records the call and deletes nothing (the
// fake keeps no branches). The default branch and a branch a worktree has checked out
// are refused like the real store; otherwise it answers Local, and Remote when asked, with
// FakeTip for the commits.
//
// For a project on GitHub, o.BeforeOrigin is called as the real store does, and its error is
// the answer. It records the call's undo as the real store does.
func (f *Fake) DeleteBranch(ctx context.Context, o project.DeleteBranchOptions) (project.DeleteBranchResult, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.Calls = append(f.Calls, fmt.Sprintf("DeleteBranch %s %s force=%t remote=%t", o.ProjectID, o.Branch, o.Force, o.Remote))
	if f.Err != nil {
		return project.DeleteBranchResult{}, f.Err
	}
	r, ok := f.projects[o.ProjectID]
	if !ok {
		return project.DeleteBranchResult{}, fmt.Errorf("%w: no project %q", project.ErrNotFound, o.ProjectID)
	}
	if err := notGit(r); err != nil {
		return project.DeleteBranchResult{}, err
	}
	if o.Branch == r.DefaultBranch {
		return project.DeleteBranchResult{}, fmt.Errorf("%w: %s is the default branch of %s", project.ErrInvalidArgument, o.Branch, r.Name)
	}
	if slices.ContainsFunc(r.Worktrees, func(w project.Worktree) bool { return w.Branch == o.Branch }) {
		return project.DeleteBranchResult{}, fmt.Errorf("%w: branch %s is checked out", project.ErrFailedPrecondition, o.Branch)
	}
	if o.Remote && r.GitHubSlug != "" && o.BeforeOrigin != nil {
		b := project.OriginBranch{Slug: r.GitHubSlug, Branch: o.Branch}
		if !o.Force {
			b.Into = r.DefaultBranch
		}
		if err := o.BeforeOrigin(ctx, b); err != nil {
			return project.DeleteBranchResult{}, err
		}
	}
	res := project.DeleteBranchResult{Local: true, LocalTip: FakeTip(o.Branch), Remote: o.Remote}
	if o.Remote && !o.Force {
		res.RemoteTip = FakeTip(o.Branch)
	}
	// Its undo, as the real store records it: pending before, live with what went.
	parts := []undo.Part{project.BranchGone{Project: o.ProjectID, Branch: o.Branch, Tip: res.LocalTip}.Part()}
	if res.RemoteTip != "" {
		parts = append(parts, project.BranchGone{Project: o.ProjectID, Branch: o.Branch, Origin: true, Tip: res.RemoteTip}.Part())
	}
	if err := undo.RecordPending(ctx, parts...); err != nil {
		return project.DeleteBranchResult{}, err
	}
	undo.Happened(ctx, parts...)
	return res, nil
}

// FakeTip is the commit DeleteBranch says the branch was at: a made-up one, the same for a name.
func FakeTip(branch string) string {
	return fmt.Sprintf("%040x", len(branch))
}

// RestoreBranch implements project.GitChanges: it records the call and answers where the branch
// was made again. A branch a worktree has checked out is refused, as the real store refuses one
// that is there.
func (f *Fake) RestoreBranch(_ context.Context, o project.RestoreBranchOptions) (project.RestoreBranchResult, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.Calls = append(f.Calls, fmt.Sprintf("RestoreBranch %s %s commit=%s origin=%s", o.ProjectID, o.Branch, o.Commit, o.OriginCommit))
	if f.Err != nil {
		return project.RestoreBranchResult{}, f.Err
	}
	r, ok := f.projects[o.ProjectID]
	if !ok {
		return project.RestoreBranchResult{}, fmt.Errorf("%w: no project %q", project.ErrNotFound, o.ProjectID)
	}
	if err := notGit(r); err != nil {
		return project.RestoreBranchResult{}, err
	}
	if o.Commit == "" && o.OriginCommit == "" {
		return project.RestoreBranchResult{}, fmt.Errorf("%w: give the commit to make %s again at", project.ErrInvalidArgument, o.Branch)
	}
	if slices.ContainsFunc(r.Worktrees, func(w project.Worktree) bool { return w.Branch == o.Branch }) {
		return project.RestoreBranchResult{}, fmt.Errorf("%w: %s exists again here; nothing changed", project.ErrFailedPrecondition, o.Branch)
	}
	return project.RestoreBranchResult{Local: o.Commit != "", Remote: o.OriginCommit != ""}, nil
}

// LostCommits implements project.GitReader: what Lost has for the branch.
func (f *Fake) LostCommits(_ context.Context, projectID, branch string, _ bool) (int, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if _, ok := f.projects[projectID]; !ok {
		return 0, fmt.Errorf("%w: no project %q", project.ErrNotFound, projectID)
	}
	n, ok := f.Lost[branch]
	if !ok {
		return 0, fmt.Errorf("%w: no branch %s", project.ErrNotFound, branch)
	}
	return n, nil
}

// BranchStands implements project.GitReader: Stands has what the test says of the branch, else it
// counts as gone, as the delete left it (the fake keeps no branches).
func (f *Fake) BranchStands(_ context.Context, b project.BranchGone) (undo.Where, string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if _, ok := f.projects[b.Project]; !ok {
		return undo.Gone, "the project was removed since"
	}
	if w, ok := f.Stands[b.Part().ID]; ok {
		return w, "changed in the test"
	}
	return undo.AsLeft, ""
}
