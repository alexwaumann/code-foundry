package pageop

import (
	"context"

	"github.com/alexwaumann/code-foundry/internal/store/action"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.GitWorktree, gitWorktree{d}) })
}

// gitWorktree is one of git.worktrees's checkouts, for a page that shows no other: a project
// can have a hundred, and any of them changing would wake it.
type gitWorktree struct{ Deps }

func (gitWorktree) Normalize(a *pageapi.CheckoutTarget) error { return checkTarget(*a) }

func (p gitWorktree) Read(_ context.Context, a pageapi.CheckoutTarget) (pageapi.Worktree, error) {
	c, err := p.findCheckout(a)
	if err != nil {
		return pageapi.Worktree{}, err
	}
	return worktree(c, p.Actions.Snapshot().Runs), nil
}

func (p gitWorktree) Changes(a pageapi.CheckoutTarget) []plugin.Change {
	return []plugin.Change{
		p.statusChange(a.ProjectID, a.Worktree),
		p.setupChange(func(r action.Run) bool { return r.ProjectID == a.ProjectID && r.Worktree == a.Worktree }),
		p.followCheckout(a),
	}
}

// followCheckout is no change: while somebody watches, it has the project store keep the
// checkout as current as one that the app shows.
func (d Deps) followCheckout(a pageapi.CheckoutTarget) plugin.Change {
	return plugin.From(func(ctx context.Context, _ func()) error {
		context.AfterFunc(ctx, d.Git.FollowCheckout(a.ProjectID, a.Worktree))
		return nil
	})
}
