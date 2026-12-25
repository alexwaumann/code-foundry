package pageop

import (
	"context"
	"errors"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider {
		return plugin.OneShot(pageapi.WorktreeCleanable, worktreeCleanable{d})
	})
}

// worktreeCleanable is what the app's cleanup dialog lists before worktree.cleanup runs: the
// store's dry run. A page sees the same list in the question that worktree.cleanup asks.
type worktreeCleanable struct{ Deps }

func (worktreeCleanable) Normalize(a *pageapi.WorktreeCleanableArgs) error {
	if a.Project == "" {
		return errors.New("expected a project's id")
	}
	return nil
}

func (p worktreeCleanable) Read(ctx context.Context, a pageapi.WorktreeCleanableArgs) (pageapi.CleanableWorktrees, error) {
	res, err := answer(p.Project.CleanupWorktrees(ctx, connect.NewRequest(&v1.CleanupWorktreesRequest{Project: a.Project, DryRun: true})))
	if err != nil {
		return pageapi.CleanableWorktrees{}, err
	}
	return pageapi.CleanableWorktrees{ProjectID: res.GetProjectId(), Items: command.CleanedWorktrees(res)}, nil
}
