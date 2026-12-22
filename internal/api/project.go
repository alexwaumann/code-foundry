package api

import (
	"context"
	"errors"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/clone"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/internal/store/newproject"
	"github.com/alexwaumann/code-foundry/internal/store/project"
)

// watchBuffer is the per-Watch-stream event buffer. A client that falls further behind
// than this gets a fresh snapshot event instead of the dropped deltas.
const watchBuffer = 256

// Project implements codefoundryv1connect.ProjectServiceHandler.
type Project struct {
	// The project store by what each RPC does with it: registered projects, reads from git
	// (gitReads' RPCs, which can reach nothing else), changes to a repository, and cleanup.
	projects project.Registry
	gitReads
	changes project.GitChanges
	cleanup project.CleanupStore
	bus     *bus.Bus
	// github and cloner back SearchGitHub, LookupGitHub and Clone (project_github.go);
	// nil answers Unimplemented.
	github gh.Finder
	cloner clone.Service
	// newProjects and owners back Create, Publish and ListPublishOwners
	// (project_create.go); nil answers Unimplemented.
	newProjects newproject.Service
	owners      gh.Owners
	// cleanupHold backs CleanupWorktrees' and RemoveWorktree's non-git check
	// (project_cleanup.go); nil holds nothing.
	cleanupHold func(project.Worktree) string
	// cleanupAbandoned backs CleanupWorktrees' project.CleanupOptions.Abandoned; nil
	// abandons nothing.
	cleanupAbandoned func(project.Worktree) bool
	// cleanupRemoving backs project.CleanupOptions.Removing; nil is nothing.
	cleanupRemoving func(context.Context, project.Worktree)
	// worktreeRemoved backs project.RemoveWorktreeOptions.Removed (WithWorktreeRemoved); nil
	// is nothing.
	worktreeRemoved func(project.Worktree)
	// stacked backs DeleteBranch's rule for pull requests (WithStacked); nil asks nothing.
	stacked gh.Stacked
	// baseFromOrigin reads projects.base_from_origin for CreateWorktree; nil is on
	// (WithBaseFromOrigin).
	baseFromOrigin func() bool
	// beforeUnregister runs before Unregister forgets a project (WithBeforeUnregister);
	// nil is nothing.
	beforeUnregister func(ctx context.Context, projectID string)
	// afterUnregister runs once Unregister forgot a project, before it replies
	// (WithAfterUnregister); nil is nothing.
	afterUnregister func(ctx context.Context, projectID string)
}

var _ codefoundryv1connect.ProjectServiceHandler = (*Project)(nil)

// ProjectStore is all of the project store a user can act on, which only ProjectService
// serves. *project.Git implements it.
type ProjectStore interface {
	project.Registry
	project.GitReader
	project.GitChanges
}

// NewProject returns a ProjectService handler over store, streaming project.Event values from b.
func NewProject(store ProjectStore, b *bus.Bus) *Project {
	return &Project{projects: store, gitReads: gitReads{git: store}, changes: store, cleanup: store, bus: b}
}

// WithBaseFromOrigin sets how CreateWorktree resolves a base
// (project.CreateWorktreeOptions.BaseFromOrigin), read per call.
func (h *Project) WithBaseFromOrigin(f func() bool) *Project {
	h.baseFromOrigin = f
	return h
}

func (h *Project) fromOrigin() bool { return h.baseFromOrigin == nil || h.baseFromOrigin() }

// Route mounts the service.
func (h *Project) Route(opts ...connect.HandlerOption) Route {
	path, handler := codefoundryv1connect.NewProjectServiceHandler(h, opts...)
	return Route{Path: path, Handler: handler}
}

// Register adds the repository containing the given path (or the folder, as a project
// without git). The path is what a user typed: "~" expands to home, and it must be
// absolute (the Add Project dialog calls this directly; the CLI goes through project.add).
func (h *Project) Register(ctx context.Context, req *connect.Request[v1.RegisterProjectRequest]) (*connect.Response[v1.RegisterProjectResponse], error) {
	path := req.Msg.GetPath()
	if path != "" {
		p, err := command.ExpandPath(path)
		if err != nil {
			return nil, connect.NewError(connect.CodeInvalidArgument, err)
		}
		path = p
	}
	r, err := h.projects.Register(ctx, path)
	if err != nil {
		return nil, projectError(err)
	}
	return connect.NewResponse(&v1.RegisterProjectResponse{Project: projectToProto(r)}), nil
}

// WithBeforeUnregister sets what runs before Unregister forgets a project: the daemon
// cleans up the worktrees the app made for it that nothing uses (docs/notes/
// workspaces-v2-fix-2-threads.md), which nothing can remove once it is gone.
func (h *Project) WithBeforeUnregister(f func(ctx context.Context, projectID string)) *Project {
	h.beforeUnregister = f
	return h
}

// WithAfterUnregister sets what runs once Unregister forgot a project, before it replies:
// the daemon has the other stores let go of it (its actions and runs, its place in
// workspaces), so the reply shows them without it. They also follow the project store's
// event, which covers a project gone any other way.
func (h *Project) WithAfterUnregister(f func(ctx context.Context, projectID string)) *Project {
	h.afterUnregister = f
	return h
}

// Unregister forgets a project.
func (h *Project) Unregister(ctx context.Context, req *connect.Request[v1.UnregisterProjectRequest]) (*connect.Response[v1.UnregisterProjectResponse], error) {
	if h.beforeUnregister != nil {
		h.beforeUnregister(ctx, req.Msg.GetId())
	}
	if err := h.projects.Unregister(ctx, req.Msg.GetId()); err != nil {
		return nil, projectError(err)
	}
	if h.afterUnregister != nil {
		h.afterUnregister(ctx, req.Msg.GetId())
	}
	return connect.NewResponse(&v1.UnregisterProjectResponse{}), nil
}

// List returns every registered project from the current snapshot.
func (h *Project) List(context.Context, *connect.Request[v1.ListProjectsRequest]) (*connect.Response[v1.ListProjectsResponse], error) {
	return connect.NewResponse(&v1.ListProjectsResponse{Projects: projectsToProto(h.projects.Snapshot().Projects)}), nil
}

// Get returns one project from the current snapshot.
func (h *Project) Get(_ context.Context, req *connect.Request[v1.GetProjectRequest]) (*connect.Response[v1.GetProjectResponse], error) {
	r, ok := h.projects.Snapshot().Project(req.Msg.GetId())
	if !ok {
		return nil, connect.NewError(connect.CodeNotFound, errors.New("project not found"))
	}
	return connect.NewResponse(&v1.GetProjectResponse{Project: projectToProto(r)}), nil
}

// CreateWorktree creates a worktree.
func (h *Project) CreateWorktree(ctx context.Context, req *connect.Request[v1.CreateWorktreeRequest]) (*connect.Response[v1.CreateWorktreeResponse], error) {
	m := req.Msg
	opts := project.CreateWorktreeOptions{
		ProjectID: m.GetProjectId(), Branch: m.GetBranch(), BaseRef: m.GetBaseRef(),
		Fetch: m.GetFetch(), BaseFromOrigin: h.fromOrigin(),
		ProbeOrigin: true, // the branch is the caller's own: ask origin before making it new
	}
	if m.BaseFromOrigin != nil { // project worktree new --base-from-origin
		opts.BaseFromOrigin = m.GetBaseFromOrigin()
	}
	w, err := h.changes.CreateWorktree(ctx, opts)
	if err != nil {
		return nil, projectError(err)
	}
	return connect.NewResponse(&v1.CreateWorktreeResponse{Worktree: worktreeToProto(w)}), nil
}

// ListRefs lists the refs a new branch can start from: local branches, then
// remote-tracking refs, plus the branch names by recency and the default branch.
// The default ref names the branch; CreateWorktree decides which copy per repository
// (project.Refs.DefaultRef).
func (h gitReads) ListRefs(ctx context.Context, req *connect.Request[v1.ListRefsRequest]) (*connect.Response[v1.ListRefsResponse], error) {
	refs, err := h.git.ListRefs(ctx, req.Msg.GetProjectId())
	if err != nil {
		return nil, projectError(err)
	}
	all := make([]string, 0, len(refs.Local)+len(refs.Remote))
	all = append(append(all, refs.Local...), refs.Remote...)
	return connect.NewResponse(&v1.ListRefsResponse{
		Refs: all, DefaultRef: refs.DefaultRef, Branches: refs.Branches, DefaultBranch: refs.DefaultBranch,
	}), nil
}

// RemoveWorktree removes a worktree; without force one the cleanup hold names (a
// thread on it, a running terminal, a workspace) is refused.
func (h *Project) RemoveWorktree(ctx context.Context, req *connect.Request[v1.RemoveWorktreeRequest]) (*connect.Response[v1.RemoveWorktreeResponse], error) {
	m := req.Msg
	if !m.GetForce() {
		if err := project.CheckHold(h.projects.Snapshot(), m.GetProjectId(), m.GetPath(), h.cleanupHold); err != nil {
			return nil, projectError(err)
		}
	}
	if err := h.changes.RemoveWorktree(ctx, project.RemoveWorktreeOptions{
		ProjectID: m.GetProjectId(), Path: m.GetPath(), DeleteBranch: m.GetDeleteBranch(), Force: m.GetForce(),
		Removed: h.worktreeRemoved,
	}); err != nil {
		return nil, projectError(err)
	}
	return connect.NewResponse(&v1.RemoveWorktreeResponse{}), nil
}

// InitGit makes a project without git a git repository.
func (h *Project) InitGit(ctx context.Context, req *connect.Request[v1.InitGitRequest]) (*connect.Response[v1.InitGitResponse], error) {
	r, err := h.changes.InitGit(ctx, req.Msg.GetId())
	if err != nil {
		return nil, projectError(err)
	}
	return connect.NewResponse(&v1.InitGitResponse{Project: projectToProto(r)}), nil
}

// Refresh reconciles one project (or all) and waits for fresh status.
func (h *Project) Refresh(ctx context.Context, req *connect.Request[v1.RefreshProjectRequest]) (*connect.Response[v1.RefreshProjectResponse], error) {
	if err := h.projects.Refresh(ctx, req.Msg.GetId()); err != nil {
		return nil, projectError(err)
	}
	return connect.NewResponse(&v1.RefreshProjectResponse{}), nil
}

// Watch sends a snapshot, then every project event until the client goes away. If the
// client falls behind and events are dropped, it sends a fresh snapshot.
func (h *Project) Watch(ctx context.Context, _ *connect.Request[v1.WatchProjectsRequest], stream *connect.ServerStream[v1.ProjectEvent]) error {
	// Subscribe before reading the snapshot so nothing published in between is lost.
	// Events already queued may predate the snapshot; each carries full state, so
	// applying them in order still converges on the latest state, if none was dropped.
	sub := bus.Subscribe[project.Event](h.bus, watchBuffer)
	defer sub.Close()
	sendSnapshot := func() error {
		return stream.Send(&v1.ProjectEvent{Event: &v1.ProjectEvent_Snapshot{
			Snapshot: &v1.ProjectSnapshot{Projects: projectsToProto(h.projects.Snapshot().Projects)},
		}})
	}
	if err := sendSnapshot(); err != nil {
		return err
	}
	for {
		select {
		case <-ctx.Done():
			return nil
		case ev, ok := <-sub.C():
			if !ok {
				return nil
			}
			if sub.Missed() {
				if err := sendSnapshot(); err != nil {
					return err
				}
				continue
			}
			if msg := eventToProto(ev); msg != nil {
				if err := stream.Send(msg); err != nil {
					return err
				}
			}
		}
	}
}

// projectError maps store errors to Connect codes.
func projectError(err error) error {
	code := connect.CodeInternal
	switch {
	case errors.Is(err, project.ErrNotFound):
		code = connect.CodeNotFound
	case errors.Is(err, project.ErrInvalidArgument):
		code = connect.CodeInvalidArgument
	case errors.Is(err, project.ErrFailedPrecondition):
		code = connect.CodeFailedPrecondition
	case errors.Is(err, context.Canceled):
		code = connect.CodeCanceled
	case errors.Is(err, context.DeadlineExceeded):
		code = connect.CodeDeadlineExceeded
	}
	return withUncommittedDetail(connect.NewError(code, err), err)
}

func eventToProto(ev project.Event) *v1.ProjectEvent {
	switch e := ev.(type) {
	case project.ProjectUpdated:
		return &v1.ProjectEvent{Event: &v1.ProjectEvent_ProjectUpdated{ProjectUpdated: projectToProto(e.Project)}}
	case project.ProjectRemoved:
		return &v1.ProjectEvent{Event: &v1.ProjectEvent_ProjectRemovedId{ProjectRemovedId: e.ID}}
	case project.WorktreeUpdated:
		return &v1.ProjectEvent{Event: &v1.ProjectEvent_WorktreeUpdated{WorktreeUpdated: worktreeToProto(e.Worktree)}}
	case project.WorktreeRemoved:
		return &v1.ProjectEvent{Event: &v1.ProjectEvent_WorktreeRemoved{
			WorktreeRemoved: &v1.WorktreeRef{ProjectId: e.ProjectID, Path: e.Path},
		}}
	case project.WorktreeDetailUpdated:
		return worktreeDetailEvent(e)
	case project.WorktreeFilesChanged:
		return worktreeFilesEvent(e)
	}
	return nil
}

func projectsToProto(rs []project.Project) []*v1.Project {
	out := make([]*v1.Project, len(rs))
	for i, r := range rs {
		out[i] = projectToProto(r)
	}
	return out
}

func projectToProto(r project.Project) *v1.Project {
	p := &v1.Project{
		Id: r.ID, Path: r.Path, Name: r.Name, DefaultBranch: r.DefaultBranch,
		GithubSlug: r.GitHubSlug, OriginPath: r.OriginPath, Error: r.Error, Remotes: r.Remotes, Git: r.Git,
		IncludeIgnored: r.IncludeIgnored, Worktrees: make([]*v1.Worktree, len(r.Worktrees)),
	}
	p.RegisteredAt = timestamp(r.RegisteredAt)
	for i, w := range r.Worktrees {
		p.Worktrees[i] = worktreeToProto(w)
	}
	return p
}

func worktreeToProto(w project.Worktree) *v1.Worktree {
	removable, reason := project.CleanupVerdict(w, time.Now())
	return &v1.Worktree{
		ProjectId: w.ProjectID, Path: w.Path, Branch: w.Branch, Head: w.Head,
		IsMain: w.IsMain, Detached: w.Detached, Status: gitStatusToProto(w.Status), MergedClean: removable,
		Managed: w.Managed, Landed: w.Landed(), CleanupReason: reason,
	}
}

// gitStatusToProto is a worktree's status (a project's worktree, a thread's checkout).
func gitStatusToProto(s project.Status) *v1.GitStatus {
	st := &v1.GitStatus{
		Upstream: s.Upstream, Ahead: int32(s.Ahead), Behind: int32(s.Behind),
		Staged: int32(s.Staged), Modified: int32(s.Modified), Untracked: int32(s.Untracked),
		Conflicted: int32(s.Conflicted), Dirty: s.Dirty,
		BaseRef: s.BaseRef, BaseAhead: int32(s.BaseAhead), BaseBehind: int32(s.BaseBehind),
		Operation: s.Operation, OperationStep: int32(s.OperationStep), OperationTotal: int32(s.OperationTotal),
		OperationBranch: s.OperationBranch, Error: s.Error,
	}
	st.RefreshedAt = timestamp(s.RefreshedAt)
	return st
}
