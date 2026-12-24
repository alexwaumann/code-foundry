package commandtest

import (
	"context"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/proto"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
)

// Action is a fake command.ActionBackend. Every call is recorded; Err, when set, is
// returned by every call.
type Action struct {
	Calls
	Err error
	// Actions is what List returns (filtered by project).
	Actions []*v1.Action
	// Runs is List's runs (filtered by project).
	Runs []*v1.ActionRun
	// Started is what Run returns; its owner fields and mode are filled from the
	// request (mode BACKGROUND when unspecified). Default: run r1 of the action.
	Started *v1.ActionRun
	// Finished is what WaitRun returns. Default: Started, exited 0.
	Finished *v1.ActionRun
	// WaitBlocks makes WaitRun wait for its ctx and fail with its error.
	WaitBlocks bool
	// Stopped is what StopRun returns. Default: the run, still running.
	Stopped *v1.ActionRun
	// LastRuns is List's last_runs (filtered by project).
	LastRuns []*v1.ActionRunRecord
	// Pick is what LastRun returns. Default: the project's first action in Actions
	// (source FIRST), else nothing.
	Pick *v1.LastActionRunResponse
}

var _ command.ActionBackend = (*Action)(nil)

func (f *Action) do(m any) error {
	f.record(m)
	return f.Err
}

// ListActions is a call of Action.List.
type ListActions struct {
	ProjectID string
}

// List returns Actions in project_id (all without one).
func (f *Action) List(_ context.Context, projectID string) (*command.ListActionsResult, error) {
	if err := f.do(ListActions{projectID}); err != nil {
		return nil, err
	}
	out := &command.ListActionsResult{}
	for _, a := range f.Actions {
		if projectID == "" || a.GetProjectId() == projectID {
			out.Actions = append(out.Actions, a)
		}
	}
	for _, run := range f.Runs {
		if projectID == "" || run.GetProjectId() == projectID {
			out.Runs = append(out.Runs, run)
		}
	}
	for _, l := range f.LastRuns {
		if projectID == "" || l.GetProjectId() == projectID {
			out.LastRuns = append(out.LastRuns, l)
		}
	}
	return out, nil
}

// LastRun returns Pick (default: the project's first action, source FIRST).
func (f *Action) LastRun(_ context.Context, r *connect.Request[v1.LastActionRunRequest]) (*connect.Response[v1.LastActionRunResponse], error) {
	if err := f.do(r.Msg); err != nil {
		return nil, err
	}
	if f.Pick != nil {
		return connect.NewResponse(proto.CloneOf(f.Pick)), nil
	}
	for _, a := range f.Actions {
		if a.GetProjectId() == r.Msg.GetProjectId() {
			return connect.NewResponse(&v1.LastActionRunResponse{Source: v1.ActionPickSource_ACTION_PICK_SOURCE_FIRST, Action: a}), nil
		}
	}
	return connect.NewResponse(&v1.LastActionRunResponse{}), nil
}

// Create returns the action as requested, id "a-new".
func (f *Action) Create(_ context.Context, p command.CreateActionParams) (*v1.Action, error) {
	if err := f.do(p); err != nil {
		return nil, err
	}
	return &v1.Action{
		Id: "a-new", ProjectId: p.ProjectID, Name: p.Name, Command: p.Command, Icon: p.Icon,
		InTerminal: p.InTerminal, OnWorktreeCreate: p.OnWorktreeCreate,
	}, nil
}

// Update returns the action with the set fields applied.
func (f *Action) Update(_ context.Context, p command.UpdateActionParams) (*v1.Action, error) {
	if err := f.do(p); err != nil {
		return nil, err
	}
	a := &v1.Action{Id: p.ID}
	for _, x := range f.Actions {
		if x.GetId() == p.ID {
			a = proto.CloneOf(x)
		}
	}
	if p.Name != nil {
		a.Name = *p.Name
	}
	return a, nil
}

// DeleteAction is a call of Action.Delete.
type DeleteAction struct {
	ID string
}

// Delete records the request.
func (f *Action) Delete(_ context.Context, id string) error {
	return f.do(DeleteAction{id})
}

// Run returns Started with the request's owner and mode.
func (f *Action) Run(_ context.Context, p command.RunActionParams) (*v1.ActionRun, error) {
	if err := f.do(p); err != nil {
		return nil, err
	}
	run := &v1.ActionRun{Id: "r1", ActionName: p.Action, State: v1.ActionRunState_ACTION_RUN_STATE_RUNNING}
	if f.Started != nil {
		run = proto.CloneOf(f.Started)
	}
	run.ThreadId, run.WorktreePath, run.ProjectId = p.ThreadID, p.WorktreePath, p.ProjectID
	if run.Mode == v1.ActionRunMode_ACTION_RUN_MODE_UNSPECIFIED {
		run.Mode = p.Mode
	}
	if run.Mode == v1.ActionRunMode_ACTION_RUN_MODE_UNSPECIFIED {
		run.Mode = v1.ActionRunMode_ACTION_RUN_MODE_BACKGROUND
	}
	if run.Mode == v1.ActionRunMode_ACTION_RUN_MODE_TERMINAL && run.TerminalId == "" {
		run.TerminalId = "t1"
	}
	return run, nil
}

// WaitActionRun is a call of Action.WaitRun.
type WaitActionRun struct {
	RunID string
}

// WaitRun returns Finished (with WaitBlocks: ctx's error once it ends).
func (f *Action) WaitRun(ctx context.Context, runID string) (*v1.ActionRun, error) {
	if err := f.do(WaitActionRun{runID}); err != nil {
		return nil, err
	}
	if f.WaitBlocks {
		<-ctx.Done()
		return nil, ctx.Err()
	}
	run := &v1.ActionRun{Id: runID, State: v1.ActionRunState_ACTION_RUN_STATE_EXITED, Mode: v1.ActionRunMode_ACTION_RUN_MODE_BACKGROUND}
	if f.Finished != nil {
		run = proto.CloneOf(f.Finished)
	}
	return run, nil
}

// StopActionRun is a call of Action.StopRun.
type StopActionRun struct {
	RunID string
}

// StopRun returns Stopped (default: the run, still running).
func (f *Action) StopRun(_ context.Context, runID string) (*v1.ActionRun, error) {
	if err := f.do(StopActionRun{runID}); err != nil {
		return nil, err
	}
	run := &v1.ActionRun{Id: runID, ActionName: "Test", State: v1.ActionRunState_ACTION_RUN_STATE_RUNNING}
	if f.Stopped != nil {
		run = proto.CloneOf(f.Stopped)
	}
	return run, nil
}
