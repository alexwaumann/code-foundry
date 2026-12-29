package api

import (
	"context"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
)

// GetPullRequestDiff returns a pull request's unified diff as GitHub renders it (REST
// compare/{base}...{head} of the cached pull request's commits, GetPullRequestDetail's, with
// Accept: application/vnd.github.v3.diff; the base side is the merge base, and a
// cross-repository pull request works the same). Cached in memory per pull request: a call whose
// cached diff is of the pull request's cached head and base is served without a request; refresh
// fetches the pull request, then the diff of the commits it has now. At most 4 MiB (truncated
// says when the rest was dropped). Without both commits cached it is REST pulls/{n}, which GitHub
// refuses over 20,000 lines or 1 MB of patch (FAILED_PRECONDITION with its message). A name alone:
// no RPC routes to it, and pages read it as diff.get (internal/pageop).
func (h *Gh) GetPullRequestDiff(ctx context.Context, req *connect.Request[v1.GetPullRequestDiffRequest]) (*connect.Response[v1.GetPullRequestDiffResponse], error) {
	d, err := h.store.PullRequestDiff(ctx, req.Msg.GetRepoSlug(), int(req.Msg.GetNumber()), req.Msg.GetRefresh())
	if err != nil {
		return nil, ghError(err)
	}
	return connect.NewResponse(&v1.GetPullRequestDiffResponse{
		Diff: d.Diff, HeadSha: d.HeadSHA, BaseSha: d.BaseSHA, Truncated: d.Truncated, FetchedAt: timestamp(d.FetchedAt),
	}), nil
}

// GetPullRequestFile returns one file of a repository at a commit (REST contents/{path}?ref= with
// Accept: application/vnd.github.raw+json), at most 1 MiB. A missing path (or a directory) is
// not_found, not an error. Cached in memory by (repository, commit, path); a commit's file never
// changes. A name alone: no RPC routes to it, and pages read it as diff.file and pr.image.
func (h *Gh) GetPullRequestFile(ctx context.Context, req *connect.Request[v1.GetPullRequestFileRequest]) (*connect.Response[v1.GetPullRequestFileResponse], error) {
	f, err := h.store.PullRequestFile(ctx, req.Msg.GetRepoSlug(), req.Msg.GetRef(), req.Msg.GetPath())
	if err != nil {
		return nil, ghError(err)
	}
	return connect.NewResponse(&v1.GetPullRequestFileResponse{
		Contents: f.Contents, Truncated: f.Truncated, Binary: f.Binary, NotFound: f.NotFound,
	}), nil
}
