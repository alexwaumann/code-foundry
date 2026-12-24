package commandtest

import (
	"context"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/proto"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
)

// GitOps is a fake command.GitOpsBackend. Every call records its request and returns a
// copy of Op (default: a succeeded op with summary "ok"). Err, when set, is returned
// instead.
type GitOps struct {
	Calls
	Err error
	Op  *v1.GitOp
	// Apps is what ListEditorApps returns.
	Apps []*v1.EditorApp
}

var _ command.GitOpsBackend = (*GitOps)(nil)

func (f *GitOps) op(req any) (*v1.GitOp, error) {
	f.record(req)
	if f.Err != nil {
		return nil, f.Err
	}
	if f.Op != nil {
		return proto.CloneOf(f.Op), nil
	}
	return &v1.GitOp{Id: "op-1", State: v1.GitOpState_GIT_OP_STATE_SUCCEEDED, Summary: "ok"}, nil
}

// GitFetch is a call of GitOps.Fetch.
type GitFetch struct {
	WorktreePath, Remote, Branch string
}

// Fetch implements command.GitOpsBackend.
func (f *GitOps) Fetch(_ context.Context, worktreePath, remote, branch string) (*v1.GitOp, error) {
	op, err := f.op(GitFetch{worktreePath, remote, branch})
	if err != nil {
		return nil, err
	}
	return op, nil
}

// GitPull is a call of GitOps.Pull.
type GitPull struct {
	WorktreePath string
	Rebase       bool
}

// Pull implements command.GitOpsBackend.
func (f *GitOps) Pull(_ context.Context, worktreePath string, rebase bool) (*v1.GitOp, error) {
	op, err := f.op(GitPull{worktreePath, rebase})
	if err != nil {
		return nil, err
	}
	return op, nil
}

// GitPush is a call of GitOps.Push.
type GitPush struct {
	WorktreePath   string
	ForceWithLease bool
}

// Push implements command.GitOpsBackend.
func (f *GitOps) Push(_ context.Context, worktreePath string, forceWithLease bool) (*v1.GitOp, error) {
	op, err := f.op(GitPush{worktreePath, forceWithLease})
	if err != nil {
		return nil, err
	}
	return op, nil
}

// CreatePullRequest implements command.GitOpsBackend.
func (f *GitOps) CreatePullRequest(_ context.Context, p command.CreatePullRequestParams) (*v1.GitOp, error) {
	op, err := f.op(p)
	if err != nil {
		return nil, err
	}
	return op, nil
}

// OpenPullRequest is a call of GitOps.OpenPullRequest.
type OpenPullRequest struct {
	WorktreePath string
}

// OpenPullRequest implements command.GitOpsBackend.
func (f *GitOps) OpenPullRequest(_ context.Context, worktreePath string) (*v1.GitOp, error) {
	op, err := f.op(OpenPullRequest{worktreePath})
	if err != nil {
		return nil, err
	}
	return op, nil
}

// OpenEditor implements command.GitOpsBackend.
func (f *GitOps) OpenEditor(_ context.Context, p command.OpenEditorParams) (*v1.GitOp, error) {
	op, err := f.op(p)
	if err != nil {
		return nil, err
	}
	return op, nil
}

// Reveal is a call of GitOps.Reveal.
type Reveal struct {
	WorktreePath, File string
}

// Reveal implements command.GitOpsBackend.
func (f *GitOps) Reveal(_ context.Context, worktreePath, file string) (*v1.GitOp, error) {
	op, err := f.op(Reveal{worktreePath, file})
	if err != nil {
		return nil, err
	}
	return op, nil
}

// OpenUrl is a call of GitOps.OpenUrl.
type OpenUrl struct {
	URL string
}

// OpenUrl implements command.GitOpsBackend.
func (f *GitOps) OpenUrl(_ context.Context, url string) (*v1.GitOp, error) {
	op, err := f.op(OpenUrl{url})
	if err != nil {
		return nil, err
	}
	return op, nil
}

// ListEditorApps implements command.GitOpsBackend: Apps.
func (f *GitOps) ListEditorApps(_ context.Context, r *connect.Request[v1.ListEditorAppsRequest]) (*connect.Response[v1.ListEditorAppsResponse], error) {
	f.record(r.Msg)
	if f.Err != nil {
		return nil, f.Err
	}
	return connect.NewResponse(&v1.ListEditorAppsResponse{Apps: f.Apps}), nil
}
