package api

import (
	"context"
	"errors"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/desktop"
	"github.com/alexwaumann/code-foundry/internal/store/gitops"
	"github.com/alexwaumann/code-foundry/internal/store/operation"
	"github.com/alexwaumann/code-foundry/internal/workflow/pr"
)

// gitopsWatchBuffer is the per-stream event buffer. Ops are few and slow; a client that
// falls this far behind gets a fresh snapshot instead.
const gitopsWatchBuffer = 64

// GitOps implements codefoundryv1connect.GitOpsServiceHandler: the Git operations over a
// gitops.Store, creating and opening pull requests over pr.Workflows, and the launches
// (editor, Finder, browser) over a desktop.Store.
type GitOps struct {
	store   gitops.Store
	prs     pr.Workflows
	desktop desktop.Store
}

var _ codefoundryv1connect.GitOpsServiceHandler = (*GitOps)(nil)

// NewGitOps returns a GitOpsService handler.
func NewGitOps(store gitops.Store, prs pr.Workflows, desk desktop.Store) *GitOps {
	return &GitOps{store: store, prs: prs, desktop: desk}
}

// Route mounts the service.
func (h *GitOps) Route(opts ...connect.HandlerOption) Route {
	path, handler := codefoundryv1connect.NewGitOpsServiceHandler(h, opts...)
	return Route{Path: path, Handler: handler}
}

// Fetch implements GitOpsServiceHandler.
func (h *GitOps) Fetch(ctx context.Context, worktreePath, remote, branch string) (*v1.GitOp, error) {
	op, err := h.store.Fetch(ctx, gitops.FetchOptions{WorktreePath: worktreePath, Remote: remote, Branch: branch})
	if err != nil {
		return nil, gitopsError(err)
	}
	return gitOpToProto(op), nil
}

// Pull implements GitOpsServiceHandler.
func (h *GitOps) Pull(ctx context.Context, worktreePath string, rebase bool) (*v1.GitOp, error) {
	op, err := h.store.Pull(ctx, gitops.PullOptions{WorktreePath: worktreePath, Rebase: rebase})
	if err != nil {
		return nil, gitopsError(err)
	}
	return gitOpToProto(op), nil
}

// Push implements GitOpsServiceHandler.
func (h *GitOps) Push(ctx context.Context, worktreePath string, forceWithLease bool) (*v1.GitOp, error) {
	op, err := h.store.Push(ctx, gitops.PushOptions{WorktreePath: worktreePath, ForceWithLease: forceWithLease})
	if err != nil {
		return nil, gitopsError(err)
	}
	return gitOpToProto(op), nil
}

// CreatePullRequest implements GitOpsServiceHandler.
func (h *GitOps) CreatePullRequest(ctx context.Context, p command.CreatePullRequestParams) (*v1.GitOp, error) {
	op, err := h.prs.Create(ctx, pr.CreateOptions{
		WorktreePath: p.WorktreePath, Title: p.Title, Body: p.Body, Draft: p.Draft, Base: p.Base,
	})
	if err != nil {
		return nil, gitopsError(err)
	}
	return gitOpToProto(op), nil
}

// OpenPullRequest implements GitOpsServiceHandler.
func (h *GitOps) OpenPullRequest(ctx context.Context, worktreePath string) (*v1.GitOp, error) {
	op, err := h.prs.Open(ctx, worktreePath)
	if err != nil {
		return nil, gitopsError(err)
	}
	return gitOpToProto(op), nil
}

// OpenEditor implements GitOpsServiceHandler.
func (h *GitOps) OpenEditor(ctx context.Context, p command.OpenEditorParams) (*v1.GitOp, error) {
	op, err := h.desktop.OpenEditor(ctx, desktop.OpenOptions{
		Dir: p.WorktreePath, File: p.File, Line: int(p.Line), App: p.App,
	})
	if err != nil {
		return nil, gitopsError(err)
	}
	return gitOpToProto(op), nil
}

// ListEditorApps implements GitOpsServiceHandler.
func (h *GitOps) ListEditorApps(ctx context.Context, req *connect.Request[v1.ListEditorAppsRequest]) (*connect.Response[v1.ListEditorAppsResponse], error) {
	apps := h.desktop.EditorApps(ctx, req.Msg.GetRefresh())
	out := &v1.ListEditorAppsResponse{Apps: make([]*v1.EditorApp, len(apps))}
	for i, a := range apps {
		out.Apps[i] = &v1.EditorApp{Name: a.Name, BundleId: a.BundleID, Path: a.Path}
	}
	return connect.NewResponse(out), nil
}

// ListAppIcons implements GitOpsServiceHandler: the icons the store has, in request
// order, each id once.
func (h *GitOps) ListAppIcons(ctx context.Context, req *connect.Request[v1.ListAppIconsRequest]) (*connect.Response[v1.ListAppIconsResponse], error) {
	ids := req.Msg.GetBundleIds()
	icons := h.desktop.AppIcons(ctx, ids)
	out := &v1.ListAppIconsResponse{}
	seen := make(map[string]bool, len(ids))
	for _, id := range ids {
		if png := icons[id]; len(png) > 0 && !seen[id] {
			seen[id] = true
			out.Icons = append(out.Icons, &v1.AppIcon{BundleId: id, Png: png})
		}
	}
	return connect.NewResponse(out), nil
}

// Reveal implements GitOpsServiceHandler.
func (h *GitOps) Reveal(ctx context.Context, worktreePath, file string) (*v1.GitOp, error) {
	op, err := h.desktop.Reveal(ctx, desktop.OpenOptions{Dir: worktreePath, File: file})
	if err != nil {
		return nil, gitopsError(err)
	}
	return gitOpToProto(op), nil
}

// OpenUrl implements GitOpsServiceHandler.
func (h *GitOps) OpenUrl(ctx context.Context, url string) (*v1.GitOp, error) {
	op, err := h.desktop.OpenURL(ctx, url)
	if err != nil {
		return nil, gitopsError(err)
	}
	return gitOpToProto(op), nil
}

func gitopsError(err error) error {
	code := connect.CodeInternal
	switch {
	case errors.Is(err, operation.ErrInvalidArgument):
		code = connect.CodeInvalidArgument
	case errors.Is(err, gitops.ErrNoRemote):
		code = connect.CodeFailedPrecondition
	case errors.Is(err, operation.ErrClosed):
		code = connect.CodeUnavailable
	case errors.Is(err, context.Canceled):
		code = connect.CodeCanceled
	case errors.Is(err, context.DeadlineExceeded):
		code = connect.CodeDeadlineExceeded
	}
	return connect.NewError(code, err)
}

func gitopsSnapshotEvent(s *operation.Snapshot) *v1.GitOpsEvent {
	return &v1.GitOpsEvent{Event: &v1.GitOpsEvent_Snapshot{Snapshot: &v1.GitOpsSnapshot{Ops: gitOpsToProto(s.Ops)}}}
}

// gitopsEventToProto maps a bus event for the EventService source.
func gitopsEventToProto(ev operation.Event) *v1.GitOpsEvent {
	op := gitOpToProto(ev.Op)
	switch ev.Type {
	case operation.Queued:
		return &v1.GitOpsEvent{Event: &v1.GitOpsEvent_Queued{Queued: op}}
	case operation.Started:
		return &v1.GitOpsEvent{Event: &v1.GitOpsEvent_Started{Started: op}}
	case operation.Finished:
		return &v1.GitOpsEvent{Event: &v1.GitOpsEvent_Finished{Finished: op}}
	default:
		return nil
	}
}

func gitOpsToProto(ops []operation.Op) []*v1.GitOp {
	out := make([]*v1.GitOp, len(ops))
	for i, o := range ops {
		out[i] = gitOpToProto(o)
	}
	return out
}

// gitOpToProto maps an op. operation.Kind and operation.State share the proto enums' values.
// The app gets the output of a finished op: the events say nothing of it growing before.
func gitOpToProto(o operation.Op) *v1.GitOp {
	if o.FinishedAt.IsZero() {
		o.Output = ""
	}
	return &v1.GitOp{
		Id:           o.ID,
		Kind:         v1.GitOpKind(o.Kind),
		State:        v1.GitOpState(o.State),
		Title:        o.Title,
		WorktreePath: o.WorktreePath,
		ProjectId:    o.ProjectID,
		Branch:       o.Branch,
		QueuedAt:     timestamp(o.QueuedAt),
		StartedAt:    timestamp(o.StartedAt),
		FinishedAt:   timestamp(o.FinishedAt),
		DurationMs:   o.Duration.Milliseconds(),
		Summary:      o.Summary,
		Output:       o.Output,
		Url:          o.URL,
	}
}
