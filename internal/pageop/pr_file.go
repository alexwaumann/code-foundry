package pageop

import (
	"cmp"
	"context"
	"errors"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.OneShotMessage(pageapi.PRFile, prFile{d}) })
}

// prFile is a file at a pull request's head commit, from the repository the head is in. A
// path with no file there is a result that says so.
type prFile struct{ Deps }

func (prFile) Normalize(a *pageapi.PRFileArgs) error {
	if !gh.IsRepoPath(a.Path) {
		return errors.New("expected a repository-relative file path")
	}
	return normalizeRevision(&a.PullRequestRevision)
}

func (p prFile) Read(ctx context.Context, a pageapi.PRFileArgs) (*v1.GetPullRequestFileResponse, error) {
	pr, err := p.pullRequestAt(ctx, a.PullRequestRevision)
	if err != nil {
		return nil, err
	}
	return answer(p.Gh.GetPullRequestFile(ctx, connect.NewRequest(&v1.GetPullRequestFileRequest{
		RepoSlug: cmp.Or(pr.GetHeadRepoSlug(), a.Repo), Ref: a.HeadSHA, Path: a.Path,
	})))
}
