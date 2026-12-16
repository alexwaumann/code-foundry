package api

import (
	"context"
	"errors"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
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
func (h *GitOps) Fetch(ctx context.Context, req *connect.Request[v1.GitFetchRequest]) (*connect.Response[v1.GitFetchResponse], error) {
	op, err := h.store.Fetch(ctx, gitops.FetchOptions{WorktreePath: req.Msg.GetWorktreePath(), Remote: req.Msg.GetRemote(), Branch: req.Msg.GetBranch()})
	if err != nil {
		return nil, gitopsError(err)
	}
	return connect.NewResponse(&v1.GitFetchResponse{Op: gitOpToProto(op)}), nil
}

// Pull implements GitOpsServiceHandler.
func (h *GitOps) Pull(ctx context.Context, req *connect.Request[v1.GitPullRequest]) (*connect.Response[v1.GitPullResponse], error) {
	op, err := h.store.Pull(ctx, gitops.PullOptions{WorktreePath: req.Msg.GetWorktreePath(), Rebase: req.Msg.GetRebase()})
	if err != nil {
		return nil, gitopsError(err)
	}
	return connect.NewResponse(&v1.GitPullResponse{Op: gitOpToProto(op)}), nil
}

// Push implements GitOpsServiceHandler.
func (h *GitOps) Push(ctx context.Context, req *connect.Request[v1.GitPushRequest]) (*connect.Response[v1.GitPushResponse], error) {
	op, err := h.store.Push(ctx, gitops.PushOptions{WorktreePath: req.Msg.GetWorktreePath(), ForceWithLease: req.Msg.GetForceWithLease()})
	if err != nil {
		return nil, gitopsError(err)
	}
	return connect.NewResponse(&v1.GitPushResponse{Op: gitOpToProto(op)}), nil
}

// CreatePullRequest implements GitOpsServiceHandler.
func (h *GitOps) CreatePullRequest(ctx context.Context, req *connect.Request[v1.CreatePullRequestRequest]) (*connect.Response[v1.CreatePullRequestResponse], error) {
	m := req.Msg
	op, err := h.prs.Create(ctx, pr.CreateOptions{
		WorktreePath: m.GetWorktreePath(), Title: m.GetTitle(), Body: m.GetBody(), Draft: m.GetDraft(), Base: m.GetBase(),
	})
	if err != nil {
		return nil, gitopsError(err)
	}
	return connect.NewResponse(&v1.CreatePullRequestResponse{Op: gitOpToProto(op)}), nil
}

// OpenPullRequest implements GitOpsServiceHandler.
func (h *GitOps) OpenPullRequest(ctx context.Context, req *connect.Request[v1.OpenPullRequestRequest]) (*connect.Response[v1.OpenPullRequestResponse], error) {
	op, err := h.prs.Open(ctx, req.Msg.GetWorktreePath())
	if err != nil {
		return nil, gitopsError(err)
	}
	return connect.NewResponse(&v1.OpenPullRequestResponse{Op: gitOpToProto(op)}), nil
}

// OpenEditor implements GitOpsServiceHandler.
func (h *GitOps) OpenEditor(ctx context.Context, req *connect.Request[v1.OpenEditorRequest]) (*connect.Response[v1.OpenEditorResponse], error) {
	op, err := h.desktop.OpenEditor(ctx, desktop.OpenOptions{
		Dir: req.Msg.GetWorktreePath(), File: req.Msg.GetFile(), Line: int(req.Msg.GetLine()), App: req.Msg.GetApp(),
	})
	if err != nil {
		return nil, gitopsError(err)
	}
	return connect.NewResponse(&v1.OpenEditorResponse{Op: gitOpToProto(op)}), nil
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
func (h *GitOps) Reveal(ctx context.Context, req *connect.Request[v1.RevealRequest]) (*connect.Response[v1.RevealResponse], error) {
	op, err := h.desktop.Reveal(ctx, desktop.OpenOptions{Dir: req.Msg.GetWorktreePath(), File: req.Msg.GetFile()})
	if err != nil {
		return nil, gitopsError(err)
	}
	return connect.NewResponse(&v1.RevealResponse{Op: gitOpToProto(op)}), nil
}

// OpenUrl implements GitOpsServiceHandler.
func (h *GitOps) OpenUrl(ctx context.Context, req *connect.Request[v1.OpenUrlRequest]) (*connect.Response[v1.OpenUrlResponse], error) {
	op, err := h.desktop.OpenURL(ctx, req.Msg.GetUrl())
	if err != nil {
		return nil, gitopsError(err)
	}
	return connect.NewResponse(&v1.OpenUrlResponse{Op: gitOpToProto(op)}), nil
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
