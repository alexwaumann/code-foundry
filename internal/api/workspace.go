package api

import (
	"context"
	"errors"
	"slices"

	"github.com/alexwaumann/code-foundry/internal/command"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/workspace"
)

// Workspace is the workspace commands' and page operations' way to a workspace.Store: records in,
// errors with Connect's codes out.
type Workspace struct {
	store workspace.Store
}

var _ command.WorkspaceBackend = (*Workspace)(nil)

// NewWorkspace returns the backend over store.
func NewWorkspace(store workspace.Store) *Workspace {
	return &Workspace{store: store}
}

// List returns every workspace.
func (h *Workspace) List(context.Context) ([]*v1.Workspace, error) {
	return workspacesToProto(h.store.Snapshot()), nil
}

// Create saves a workspace and makes its managed dir.
func (h *Workspace) Create(ctx context.Context, p command.CreateWorkspaceParams) (*v1.Workspace, error) {
	w, err := h.store.Create(ctx, workspace.CreateOptions{Name: p.Name, Members: p.Members, RootPath: p.RootPath, DefaultPrimary: p.DefaultPrimary})
	if err != nil {
		return nil, workspaceError(err)
	}
	return workspaceToProto(w), nil
}

// AddProject adds a member project.
func (h *Workspace) AddProject(ctx context.Context, ref, projectRef string) (*v1.Workspace, error) {
	w, err := h.store.AddProject(ctx, ref, projectRef)
	if err != nil {
		return nil, workspaceError(err)
	}
	return workspaceToProto(w), nil
}

// RemoveProject drops a member project.
func (h *Workspace) RemoveProject(ctx context.Context, ref, projectRef string) (*v1.Workspace, error) {
	w, err := h.store.RemoveProject(ctx, ref, projectRef)
	if err != nil {
		return nil, workspaceError(err)
	}
	return workspaceToProto(w), nil
}

// Rename renames a workspace.
func (h *Workspace) Rename(ctx context.Context, ref, name string) (*v1.Workspace, error) {
	w, err := h.store.Rename(ctx, ref, name)
	if err != nil {
		return nil, workspaceError(err)
	}
	return workspaceToProto(w), nil
}

// SetDefaultPrimary sets where new threads in a workspace start.
func (h *Workspace) SetDefaultPrimary(ctx context.Context, ref, defaultPrimary string) (*v1.Workspace, error) {
	w, err := h.store.SetDefaultPrimary(ctx, ref, defaultPrimary)
	if err != nil {
		return nil, workspaceError(err)
	}
	return workspaceToProto(w), nil
}

// SetRoot points a rooted workspace at another folder.
func (h *Workspace) SetRoot(ctx context.Context, ref, rootPath string) (*v1.Workspace, error) {
	w, err := h.store.SetRoot(ctx, ref, rootPath)
	if err != nil {
		return nil, workspaceError(err)
	}
	return workspaceToProto(w), nil
}

// Remove forgets a workspace.
func (h *Workspace) Remove(ctx context.Context, ref string) error {
	if err := h.store.Remove(ctx, ref); err != nil {
		return workspaceError(err)
	}
	return nil
}

// workspaceEventToProto converts a bus event (or a *workspace.Snapshot) to the wire
// event.
func workspaceEventToProto(ev workspace.Event) *v1.WorkspaceEvent {
	switch e := ev.(type) {
	case *workspace.Snapshot:
		return &v1.WorkspaceEvent{Event: &v1.WorkspaceEvent_Snapshot{Snapshot: &v1.WorkspaceSnapshot{Workspaces: workspacesToProto(e)}}}
	case workspace.Updated:
		return &v1.WorkspaceEvent{Event: &v1.WorkspaceEvent_Updated{Updated: workspaceToProto(e.Workspace)}}
	case workspace.Removed:
		return &v1.WorkspaceEvent{Event: &v1.WorkspaceEvent_RemovedId{RemovedId: e.ID}}
	}
	return nil
}

func workspacesToProto(snap *workspace.Snapshot) []*v1.Workspace {
	if snap == nil {
		return nil
	}
	out := make([]*v1.Workspace, len(snap.Workspaces))
	for i, w := range snap.Workspaces {
		out[i] = workspaceToProto(w)
	}
	return out
}

func workspaceToProto(w workspace.Workspace) *v1.Workspace {
	p := &v1.Workspace{Id: w.ID, Name: w.Name, Members: slices.Clone(w.Members), RootPath: w.RootPath,
		DefaultPrimary: w.DefaultPrimary, ManagedDir: w.ManagedDir, Instructions: w.Instructions, Skills: slices.Clone(w.Skills),
		RootMissing: w.RootMissing}
	p.CreatedAt = timestamp(w.CreatedAt)
	return p
}

// workspaceError maps store errors to Connect codes.
func workspaceError(err error) error {
	code := connect.CodeInternal
	switch {
	case errors.Is(err, workspace.ErrNotFound):
		code = connect.CodeNotFound
	case errors.Is(err, workspace.ErrInvalidArgument):
		code = connect.CodeInvalidArgument
	case errors.Is(err, workspace.ErrFailedPrecondition):
		code = connect.CodeFailedPrecondition
	case errors.Is(err, context.Canceled):
		code = connect.CodeCanceled
	case errors.Is(err, context.DeadlineExceeded):
		code = connect.CodeDeadlineExceeded
	}
	return connect.NewError(code, err)
}
