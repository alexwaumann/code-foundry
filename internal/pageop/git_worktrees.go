package pageop

import (
	"context"
	"errors"
	"slices"

	"github.com/alexwaumann/code-foundry/internal/store/action"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.GitWorktrees, gitWorktrees{d}) })
}

// gitWorktrees is a project's checkouts, from the project store's snapshot. The store follows
// every registered checkout by itself, so a read starts nothing. Nor does a watch have any of
// them followed more closely: that is for who watches one (followCheckout).
type gitWorktrees struct{ Deps }

func (gitWorktrees) Normalize(a *pageapi.GitWorktreesArgs) error {
	if a.Project == "" {
		return errors.New("expected a project's id")
	}
	return nil
}

func (p gitWorktrees) Read(_ context.Context, a pageapi.GitWorktreesArgs) (pageapi.ProjectWorktrees, error) {
	st, err := p.gitStatus(a.Project)
	if err != nil {
		return pageapi.ProjectWorktrees{}, err
	}
	out := pageapi.ProjectWorktrees{State: pageapi.WorktreesCurrent, DefaultBranch: st.DefaultBranch, Remotes: st.Remotes}
	switch st.State {
	case project.GitCached:
		out.State = pageapi.WorktreesCached
	case project.GitNone:
		out.State = pageapi.WorktreesNotGit
	}
	out.Worktrees = make([]pageapi.Worktree, len(st.Checkouts))
	runs := p.Actions.Snapshot().Runs
	for i, c := range st.Checkouts {
		out.Worktrees[i] = worktree(c, runs)
	}
	return out, nil
}

// gitStatus is a project's Git state, or why there is none.
func (d Deps) gitStatus(projectID string) (project.GitStatus, error) {
	st, ok := d.Git.GitStatus(projectID)
	if !ok {
		return st, pageapi.Errorf(pageapi.NotFound, "no project with the id %q", projectID)
	}
	switch st.State {
	case project.GitCurrent, project.GitCached, project.GitNone:
		return st, nil
	case project.GitLoading:
		return st, pageapi.Errorf(pageapi.Unavailable, "the project's checkouts have not been read yet")
	}
	return st, pageapi.Errorf(pageapi.Unavailable, "cannot read the project's checkouts: %s", st.Error)
}

// worktree is a checkout as git.worktrees and git.worktree give it. runs are the app's, the
// newest first.
func worktree(c project.Checkout, runs []action.Run) pageapi.Worktree {
	out := pageapi.Worktree{
		Path: c.Path, Main: c.Main, Managed: c.Managed, Branch: c.Branch, Head: c.Head,
		State: pageapi.WorktreeState(c.State), Error: c.Error, ReadAt: utc(c.ReadAt),
		Cleanup: pageapi.WorktreeCleanup{Removable: c.Cleanup.Removable, Reason: c.Cleanup.Reason}, Setup: setup(c.Path, runs),
	}
	if c.State == project.GitLoading || c.State == project.GitUnavailable {
		return out
	}
	s := &pageapi.WorktreeStatus{
		Staged: int32(c.Staged), Modified: int32(c.Modified), Untracked: int32(c.Untracked), Conflicted: int32(c.Conflicted),
	}
	if c.Upstream != "" {
		s.Upstream = &pageapi.WorktreeUpstream{Name: c.Upstream, Gone: c.UpstreamGone, Ahead: int32(c.Ahead), Behind: int32(c.Behind)}
	}
	if c.BaseRef != "" {
		s.Base = &pageapi.WorktreeBase{Name: c.BaseRef, Ahead: int32(c.BaseAhead), Behind: int32(c.BaseBehind), Landed: c.Landed}
	}
	if c.Operation != "" {
		s.Operation = &pageapi.WorktreeOperation{
			Kind: pageapi.GitOperation(c.Operation), Step: int32(c.OperationStep), Total: int32(c.OperationTotal), Branch: c.OperationBranch,
		}
	}
	out.Status = s
	return out
}

// setup is the runs that the worktree at path was set up with: of the last thread it was made
// for, if one was at this path before, and of an action the newest.
func setup(path string, runs []action.Run) []pageapi.WorktreeSetup {
	out, thread, seen := []pageapi.WorktreeSetup{}, "", map[string]bool{}
	for _, r := range runs {
		if r.Trigger != action.TriggerWorktreeCreate || r.Worktree != path || thread != "" && r.ThreadID != thread || seen[r.ActionID] {
			continue
		}
		thread, seen[r.ActionID] = r.ThreadID, true
		s := pageapi.WorktreeSetup{Action: r.ActionName, State: runState(r)}
		if s.State == pageapi.ActionRunFailed {
			s.ExitCode = int32(r.ExitCode)
		}
		out = append(out, s)
	}
	slices.Reverse(out)
	return out
}

func (p gitWorktrees) Changes(a pageapi.GitWorktreesArgs) []plugin.Change {
	return []plugin.Change{p.statusChange(a.Project, ""), p.setupChange(func(r action.Run) bool { return r.ProjectID == a.Project })}
}

// statusChange is a change of the checkout at path, or of any of the project's for "". Either
// way one that came or went is a change.
func (d Deps) statusChange(projectID, path string) plugin.Change {
	return plugin.On(d.Bus, func(e project.GitStatusChanged) bool {
		return e.ProjectID == projectID && (path == "" || e.Path == "" || e.Path == path)
	})
}

// setupChange is a change of what setup gives for the worktrees whose runs are of them.
func (d Deps) setupChange(of func(action.Run) bool) plugin.Change {
	return plugin.On(d.Bus, func(e action.Event) bool {
		switch e := e.(type) {
		case action.RunUpdated:
			return e.Run.Trigger == action.TriggerWorktreeCreate && of(e.Run)
		case action.RunRemoved: // it does not say whose, and a look costs nothing
			return true
		}
		return false
	})
}
