package pageop

import (
	"context"
	"slices"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/action"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/internal/store/workspace"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.ThreadCheckouts, threadCheckouts{d}) })
}

// threadCheckouts is where a thread works. What Git knows of a checkout is as git.worktrees
// gives it, from the same snapshot.
type threadCheckouts struct{ Deps }

func (threadCheckouts) Normalize(a *pageapi.ThreadIDArgs) error { return needID(&a.ID) }

func (p threadCheckouts) Read(ctx context.Context, a pageapi.ThreadIDArgs) (out pageapi.ThreadCheckoutList, err error) {
	res, err := answer(p.Thread.Checkouts(ctx, connect.NewRequest(&v1.ThreadCheckoutsRequest{Id: a.ID})))
	if err != nil {
		return out, err
	}
	out = pageapi.ThreadCheckoutList{
		WorkspaceID: res.GetWorkspaceId(), WorkspaceName: res.GetWorkspaceName(), WorkspaceDir: res.GetWorkspaceDir(),
		DirMissing: res.GetWorkspaceDirMissing(), Strays: res.GetWorkspaceStrays(),
	}
	runs := p.Actions.Snapshot().Runs
	for _, c := range res.GetCheckouts() {
		checkout := pageapi.ThreadCheckoutDetails{
			ProjectID: c.GetProjectId(), ProjectName: c.GetProjectName(), Path: c.GetPath(), Primary: c.GetPrimary(), Git: c.GetGit(), Missing: c.GetMissing(),
			Own: c.GetWorktreeMode(), CreatedBranch: c.GetCreatedBranch(), Moved: c.GetMoved(), Instructions: c.GetInstructions(),
		}
		if git, ok := p.Git.GitStatus(c.GetProjectId()); ok && c.GetGit() {
			if i := slices.IndexFunc(git.Checkouts, func(g project.Checkout) bool { return g.Path == c.GetPath() }); i >= 0 {
				w := worktree(git.Checkouts[i], runs)
				checkout.Worktree = &w
			}
		}
		out.Checkouts = append(out.Checkouts, checkout)
	}
	return out, nil
}

func (p threadCheckouts) Changes(a pageapi.ThreadIDArgs) []plugin.Change {
	works := func(projectID string) bool {
		t, _ := p.Threads.Snapshot().Thread(a.ID)
		return slices.Contains(t.Projects(), projectID)
	}
	return []plugin.Change{calm(
		p.onThread(a.ID),
		plugin.On(p.Bus, func(e project.GitStatusChanged) bool {
			return works(e.ProjectID)
		}),
		plugin.On(p.Bus, func(e project.Event) bool { // its name, and whether it is registered
			switch e := e.(type) {
			case project.ProjectUpdated:
				return works(e.Project.ID)
			case project.ProjectRemoved:
				return works(e.ID)
			}
			return false
		}),
		p.setupChange(func(r action.Run) bool { return works(r.ProjectID) }),
		plugin.On[workspace.Event](p.Bus, nil), // there are few, and they change seldom
	)}
}
