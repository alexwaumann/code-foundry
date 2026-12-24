package api

import (
	"context"
	"errors"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
)

// GhService's draft and auto-merge writes: SetPullRequestDraft and
// SetPullRequestAutoMerge. Thin: the gh store checks the state, sends the mutation, and
// shows the change.

// SetPullRequestDraft marks a pull request ready for review or converts it to a draft.
func (h *Gh) SetPullRequestDraft(ctx context.Context, repoSlug string, number int, draft bool) (*command.SetPullRequestDraftResult, error) {
	r, err := h.store.SetPullRequestDraft(ctx, repoSlug, number, draft)
	if err != nil {
		return nil, ghError(err)
	}
	return &command.SetPullRequestDraftResult{Draft: r.Draft, Message: r.Message}, nil
}

// SetPullRequestAutoMerge enables or disables GitHub's auto-merge.
func (h *Gh) SetPullRequestAutoMerge(ctx context.Context, p command.SetPullRequestAutoMergeParams) (*command.SetPullRequestAutoMergeResult, error) {
	c := gh.AutoMergeChange{Enabled: p.Enabled}
	if c.Enabled {
		method, ok := mergeMethods[p.Method]
		if !ok {
			return nil, connect.NewError(connect.CodeInvalidArgument, errors.New("method is required to enable auto-merge: merge, squash, or rebase"))
		}
		c.Method, c.ExpectedHeadSHA = method, p.ExpectedHeadSHA
	}
	r, err := h.store.SetPullRequestAutoMerge(ctx, p.RepoSlug, p.Number, c)
	if err != nil {
		return nil, ghError(err)
	}
	return &command.SetPullRequestAutoMergeResult{
		Enabled: r.Enabled, Method: mergeMethodToProto(r.Method), Message: r.Message,
	}, nil
}

// mergeMethodToProto maps a merge method; "" is UNSPECIFIED.
func mergeMethodToProto(m gh.MergeMethod) v1.PullRequestMergeMethod {
	return enumOf[v1.PullRequestMergeMethod](v1.PullRequestMergeMethod_value, "PULL_REQUEST_MERGE_METHOD_", string(m))
}
