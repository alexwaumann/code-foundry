package api

import (
	"context"
	"errors"
	"strings"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/action"
)

// Action implements codefoundryv1connect.ActionServiceHandler over an action.Store.
type Action struct {
	store action.Store
}

var _ codefoundryv1connect.ActionServiceHandler = (*Action)(nil)

// NewAction returns an ActionService handler. b must be the bus the store publishes
// action.Event on.
func NewAction(store action.Store) *Action { return &Action{store: store} }

// Route mounts the service.
func (h *Action) Route(opts ...connect.HandlerOption) Route {
	path, handler := codefoundryv1connect.NewActionServiceHandler(h, opts...)
	return Route{Path: path, Handler: handler}
}

// List returns a project's actions (every project's without project_id), the runs and
// each action's newest run record.
func (h *Action) List(ctx context.Context, projectID string) (*command.ListActionsResult, error) {
	snap := h.store.Snapshot()
	acts := snap.ForProject(projectID)
	out := &command.ListActionsResult{Actions: actionsToProto(acts)}
	for _, r := range snap.Runs {
		if projectID == "" || r.ProjectID == projectID {
			out.Runs = append(out.Runs, actionRunToProto(r))
		}
	}
	recs, err := h.store.RunRecords(ctx, projectID)
	if err != nil {
		return nil, actionError(err)
	}
	latest := action.LatestByAction(recs)
	listed := make(map[string]bool, len(acts))
	for _, a := range acts {
		listed[a.ID] = true
	}
	for _, r := range recs {
		if l, ok := latest[r.ActionID]; ok && l.RunID == r.RunID && listed[r.ActionID] {
			out.LastRuns = append(out.LastRuns, actionRunRecordToProto(r))
		}
	}
	return out, nil
}

// LastRun picks the action a thread's card offers (action.PickAction).
func (h *Action) LastRun(ctx context.Context, req *connect.Request[v1.LastActionRunRequest]) (*connect.Response[v1.LastActionRunResponse], error) {
	projectID := req.Msg.GetProjectId()
	if projectID == "" {
		return nil, connect.NewError(connect.CodeInvalidArgument, errors.New("project_id is required"))
	}
	recs, err := h.store.RunRecords(ctx, projectID)
	if err != nil {
		return nil, actionError(err)
	}
	return connect.NewResponse(actionPickToProto(action.PickAction(h.store.Snapshot().ForProject(projectID), recs, req.Msg.GetThreadId()))), nil
}

// Create adds an action.
func (h *Action) Create(ctx context.Context, p command.CreateActionParams) (*v1.Action, error) {
	a, err := h.store.Create(ctx, action.CreateOptions{
		ProjectID: p.ProjectID, Name: p.Name, Command: p.Command, Icon: actionIconFromProto(p.Icon),
		InTerminal: p.InTerminal, OnWorktreeCreate: p.OnWorktreeCreate,
	})
	if err != nil {
		return nil, actionError(err)
	}
	return actionToProto(a), nil
}

// Update changes the fields that are set.
func (h *Action) Update(ctx context.Context, params command.UpdateActionParams) (*v1.Action, error) {
	o := action.UpdateOptions{ID: params.ID, Name: params.Name, Command: params.Command, InTerminal: params.InTerminal, OnWorktreeCreate: params.OnWorktreeCreate}
	if params.Icon != nil {
		icon := actionIconFromProto(*params.Icon)
		if icon == "" {
			return nil, connect.NewError(connect.CodeInvalidArgument, errors.New("icon: unspecified"))
		}
		o.Icon = &icon
	}
	if params.Position != nil {
		o.Position = params.Position
	}
	a, err := h.store.Update(ctx, o)
	if err != nil {
		return nil, actionError(err)
	}
	return actionToProto(a), nil
}

// Delete forgets an action.
func (h *Action) Delete(ctx context.Context, id string) error {
	if err := h.store.Delete(ctx, id); err != nil {
		return actionError(err)
	}
	return nil
}

// Run starts an action for a thread or a worktree.
func (h *Action) Run(ctx context.Context, p command.RunActionParams) (*v1.ActionRun, error) {
	mode := action.ModeDefault
	switch p.Mode {
	case v1.ActionRunMode_ACTION_RUN_MODE_TERMINAL:
		mode = action.ModeTerminal
	case v1.ActionRunMode_ACTION_RUN_MODE_BACKGROUND:
		mode = action.ModeBackground
	}
	r, err := h.store.Run(ctx, action.RunOptions{
		Action: p.Action, ThreadID: p.ThreadID, Worktree: p.WorktreePath, ProjectID: p.ProjectID, Mode: mode,
	})
	if err != nil {
		return nil, actionError(err)
	}
	return actionRunToProto(r), nil
}

// GetRun returns a run with its output so far.
func (h *Action) GetRun(ctx context.Context, req *connect.Request[v1.GetActionRunRequest]) (*connect.Response[v1.GetActionRunResponse], error) {
	r, err := h.store.GetRun(ctx, req.Msg.GetRunId())
	if err != nil {
		return nil, actionError(err)
	}
	return connect.NewResponse(&v1.GetActionRunResponse{Run: actionRunToProto(r)}), nil
}

// WaitRun returns a run once it has finished.
func (h *Action) WaitRun(ctx context.Context, runID string) (*v1.ActionRun, error) {
	r, err := h.store.Wait(ctx, runID)
	if err != nil {
		return nil, actionError(err)
	}
	return actionRunToProto(r), nil
}

// StopRun ends a running run and returns it (usually still running).
func (h *Action) StopRun(ctx context.Context, runID string) (*v1.ActionRun, error) {
	r, err := h.store.StopRun(ctx, runID)
	if err != nil {
		return nil, actionError(err)
	}
	return actionRunToProto(r), nil
}

// actionEventToProto converts a bus event (or a *action.Snapshot) to the wire event.
func actionEventToProto(ev action.Event) *v1.ActionEvent {
	switch e := ev.(type) {
	case *action.Snapshot:
		snap := &v1.ActionSnapshot{Actions: actionsToProto(e.Actions)}
		for _, r := range e.Runs {
			snap.Runs = append(snap.Runs, actionRunToProto(r))
		}
		return &v1.ActionEvent{Event: &v1.ActionEvent_Snapshot{Snapshot: snap}}
	case action.Updated:
		return &v1.ActionEvent{Event: &v1.ActionEvent_Updated{Updated: actionToProto(e.Action)}}
	case action.Removed:
		return &v1.ActionEvent{Event: &v1.ActionEvent_RemovedId{RemovedId: e.ID}}
	case action.RunUpdated:
		r := e.Run
		r.Output = "" // events never carry output
		return &v1.ActionEvent{Event: &v1.ActionEvent_RunUpdated{RunUpdated: actionRunToProto(r)}}
	case action.RunRemoved:
		return &v1.ActionEvent{Event: &v1.ActionEvent_RunRemovedId{RunRemovedId: e.ID}}
	case action.RunFinished:
		return &v1.ActionEvent{Event: &v1.ActionEvent_RunFinished{RunFinished: &v1.ActionRunFinished{
			RunId: e.RunID, ActionId: e.ActionID, ActionName: e.ActionName, ProjectId: e.ProjectID, ThreadId: e.ThreadID,
			ExitCode: int32(e.ExitCode), Mode: actionModeToProto(e.Mode), Trigger: actionTriggerToProto(e.Trigger),
			TerminalId: e.TerminalID,
		}}}
	}
	return nil
}

var actionIcons = map[string]v1.ActionIcon{
	action.IconPlay:      v1.ActionIcon_ACTION_ICON_PLAY,
	action.IconTest:      v1.ActionIcon_ACTION_ICON_TEST,
	action.IconLint:      v1.ActionIcon_ACTION_ICON_LINT,
	action.IconConfigure: v1.ActionIcon_ACTION_ICON_CONFIGURE,
	action.IconBuild:     v1.ActionIcon_ACTION_ICON_BUILD,
	action.IconDebug:     v1.ActionIcon_ACTION_ICON_DEBUG,
}

// actionIconFromProto is the store's icon name; "" for UNSPECIFIED (Create's default).
func actionIconFromProto(i v1.ActionIcon) string {
	for name, p := range actionIcons {
		if p == i {
			return name
		}
	}
	return ""
}

func actionsToProto(as []action.Action) []*v1.Action {
	out := make([]*v1.Action, len(as))
	for i, a := range as {
		out[i] = actionToProto(a)
	}
	return out
}

func actionToProto(a action.Action) *v1.Action {
	p := &v1.Action{
		Id: a.ID, ProjectId: a.ProjectID, Name: a.Name, Command: a.Command, Icon: actionIcons[a.Icon],
		InTerminal: a.InTerminal, OnWorktreeCreate: a.OnWorktreeCreate, Position: int32(a.Position),
	}
	p.CreatedAt = timestamp(a.CreatedAt)
	p.UpdatedAt = timestamp(a.UpdatedAt)
	return p
}

func actionModeToProto(m action.Mode) v1.ActionRunMode {
	switch m {
	case action.ModeTerminal:
		return v1.ActionRunMode_ACTION_RUN_MODE_TERMINAL
	case action.ModeBackground:
		return v1.ActionRunMode_ACTION_RUN_MODE_BACKGROUND
	}
	return v1.ActionRunMode_ACTION_RUN_MODE_UNSPECIFIED
}

func actionTriggerToProto(t action.Trigger) v1.ActionRunTrigger {
	switch t {
	case action.TriggerUser:
		return v1.ActionRunTrigger_ACTION_RUN_TRIGGER_USER
	case action.TriggerWorktreeCreate:
		return v1.ActionRunTrigger_ACTION_RUN_TRIGGER_WORKTREE_CREATE
	}
	return v1.ActionRunTrigger_ACTION_RUN_TRIGGER_UNSPECIFIED
}

func actionRunToProto(r action.Run) *v1.ActionRun {
	p := &v1.ActionRun{
		Id: r.ID, ActionId: r.ActionID, ActionName: r.ActionName, Command: r.Command, ProjectId: r.ProjectID,
		ThreadId: r.ThreadID, WorktreePath: r.Worktree, Mode: actionModeToProto(r.Mode), TerminalId: r.TerminalID,
		// A proto string must be valid UTF-8 (the store already replaces invalid bytes).
		Trigger: actionTriggerToProto(r.Trigger), Output: strings.ToValidUTF8(r.Output, "\uFFFD"), OutputTruncated: r.Truncated,
		State: v1.ActionRunState_ACTION_RUN_STATE_RUNNING,
	}
	for _, port := range r.Ports {
		p.Ports = append(p.Ports, uint32(port))
	}
	if r.State == action.RunExited {
		p.State, p.ExitCode = v1.ActionRunState_ACTION_RUN_STATE_EXITED, int32(r.ExitCode)
	}
	p.StartedAt = timestamp(r.StartedAt)
	p.FinishedAt = timestamp(r.FinishedAt)
	return p
}

func actionRunRecordToProto(r action.RunRecord) *v1.ActionRunRecord {
	p := &v1.ActionRunRecord{
		RunId: r.RunID, ActionId: r.ActionID, ProjectId: r.ProjectID, ThreadId: r.ThreadID,
		Mode: actionModeToProto(r.Mode), Trigger: actionTriggerToProto(r.Trigger),
	}
	p.StartedAt = timestamp(r.StartedAt)
	return p
}

// actionPickSources maps action.PickSource to the proto enum.
var actionPickSources = map[action.PickSource]v1.ActionPickSource{
	action.PickThread:  v1.ActionPickSource_ACTION_PICK_SOURCE_THREAD,
	action.PickProject: v1.ActionPickSource_ACTION_PICK_SOURCE_PROJECT,
	action.PickFirst:   v1.ActionPickSource_ACTION_PICK_SOURCE_FIRST,
}

func actionPickToProto(p action.Pick) *v1.LastActionRunResponse {
	out := &v1.LastActionRunResponse{Source: actionPickSources[p.Source]}
	if p.Source == action.PickNone {
		return out
	}
	out.Action = actionToProto(p.Action)
	if p.Last.RunID != "" {
		out.Last = actionRunRecordToProto(p.Last)
	}
	return out
}

// actionError maps store errors to Connect codes.
func actionError(err error) error {
	code := connect.CodeInternal
	switch {
	case errors.Is(err, action.ErrNotFound):
		code = connect.CodeNotFound
	case errors.Is(err, action.ErrInvalidArgument):
		code = connect.CodeInvalidArgument
	case errors.Is(err, action.ErrFailedPrecondition):
		code = connect.CodeFailedPrecondition
	case errors.Is(err, action.ErrClosed):
		code = connect.CodeUnavailable
	case errors.Is(err, context.Canceled):
		code = connect.CodeCanceled
	case errors.Is(err, context.DeadlineExceeded):
		code = connect.CodeDeadlineExceeded
	}
	return connect.NewError(code, err)
}
