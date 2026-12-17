package pageop

import (
	"cmp"
	"context"
	"errors"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/fsx"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.OneShot(pageapi.PRFile, prFile{d}) })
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

func (p prFile) Read(ctx context.Context, a pageapi.PRFileArgs) (pageapi.PullRequestFile, error) {
	pr, err := p.pullRequestAt(ctx, a.PullRequestRevision)
	if err != nil {
		return pageapi.PullRequestFile{}, err
	}
	f, err := answer(p.Gh.GetPullRequestFile(ctx, connect.NewRequest(&v1.GetPullRequestFileRequest{
		RepoSlug: cmp.Or(pr.GetHeadRepoSlug(), a.Repo), Ref: a.HeadSHA, Path: a.Path,
	})))
	if err != nil || f.GetNotFound() {
		return pageapi.PullRequestFile{}, err
	}
	data := f.GetContents()
	if f.GetTruncated() {
		data = wholeRunes(data)
	}
	out := pageapi.PullRequestFile{Exists: true, Binary: f.GetBinary(), Truncated: f.GetTruncated()}
	var cut bool
	out.FileContents, cut = textOrBytes(fsx.DetectMIME(a.Path, data[:min(len(data), fsx.BinarySniff)]), data, f.GetBinary())
	if out.Contents != nil {
		out.Contents = f.GetContents() // all of the bytes, also those of a character that was cut
	}
	out.Truncated = out.Truncated || cut
	return out, nil
}
