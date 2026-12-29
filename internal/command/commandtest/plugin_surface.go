package commandtest

import (
	"context"
	"fmt"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
)

// PluginSurface is a fake command.PluginSurfaceBackend. Every call is recorded; Err,
// when set, is returned by every call.
type PluginSurface struct {
	Calls
	Err error
	// Got is what GetSurface returns.
	Got *command.GetSurfaceResult
}

var _ command.PluginSurfaceBackend = (*PluginSurface)(nil)

// GetSurface returns Got.
func (f *PluginSurface) GetSurface(_ context.Context, p command.GetSurfaceParams) (*command.GetSurfaceResult, error) {
	f.record(p)
	if f.Err != nil {
		return nil, f.Err
	}
	return f.Got, nil
}

// Act answers with the request's version.
func (f *PluginSurface) Act(_ context.Context, r *connect.Request[v1.SurfaceActRequest]) (*connect.Response[v1.SurfaceActResponse], error) {
	f.record(r.Msg)
	if f.Err != nil {
		return nil, f.Err
	}
	return connect.NewResponse(&v1.SurfaceActResponse{Version: r.Msg.GetVersion()}), nil
}

// PullRequestChecks is a fake command.PullRequestChecksBackend answering Res.
type PullRequestChecks struct {
	Calls
	Err error
	Res *command.GetPullRequestResult
}

var _ command.PullRequestChecksBackend = (*PullRequestChecks)(nil)

// GetPullRequest is a call of Gh.GetPullRequest.
type GetPullRequest struct {
	RepoSlug string
	Number   int
}

// GetPullRequest returns Res.
func (f *PullRequestChecks) GetPullRequest(_ context.Context, repoSlug string, number int) (*command.GetPullRequestResult, error) {
	f.record(GetPullRequest{repoSlug, number})
	if f.Err != nil {
		return nil, f.Err
	}
	return f.Res, nil
}

// PullRequestRecords is a fake command.PullRequestRecords: the daemon's record of each pull
// request in PRs by "owner/name#number", else Err (or a not-found error).
type PullRequestRecords struct {
	PRs map[string]*v1.PullRequest
	Err error
}

var _ command.PullRequestRecords = (*PullRequestRecords)(nil)

// PullRequestSummary returns the record of slug#number.
func (f *PullRequestRecords) PullRequestSummary(_ context.Context, slug string, number int) (*v1.PullRequest, error) {
	if pr, ok := f.PRs[fmt.Sprintf("%s#%d", slug, number)]; ok {
		return pr, nil
	}
	if f.Err != nil {
		return nil, f.Err
	}
	return nil, fmt.Errorf("no record of %s#%d", slug, number)
}
