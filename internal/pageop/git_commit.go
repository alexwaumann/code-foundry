package pageop

import (
	"context"

	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.OneShot(pageapi.GitCommit, gitCommit{d}) })
}

// gitCommit reads one commit. Only a SHA names it, which is why its result holds for ever.
type gitCommit struct{ Deps }

func (gitCommit) Normalize(a *pageapi.GitCommitArgs) error { return checkTarget(a.CheckoutTarget) }

func (p gitCommit) Read(ctx context.Context, a pageapi.GitCommitArgs) (pageapi.CommitDetails, error) {
	if _, err := p.findCheckout(a.CheckoutTarget); err != nil {
		return pageapi.CommitDetails{}, err
	}
	c, err := p.Git.Commit(ctx, project.CompareCommitRequest{ProjectID: a.ProjectID, Path: a.Worktree, SHA: a.Commit})
	if err != nil {
		return pageapi.CommitDetails{}, compareError(ctx, err, "reading this commit")
	}
	return pageapi.CommitDetails{Commit: commit(c.CompareCommit), AuthorEmail: c.AuthorEmail, Body: c.Body}, nil
}
