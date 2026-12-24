package commandtest

import (
	"context"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/proto"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
)

// Update is a fake command.UpdateBackend. Every call returns Status (Download moves it
// to DOWNLOADING first, Install to INSTALLED); Err, when set, is returned instead, and
// InstallErr fails Install alone. Relaunch and RequestRestart report Delivered.
type Update struct {
	Calls
	Err        error
	InstallErr error
	Status     *v1.UpdateStatus
	Delivered  int32
}

var _ command.UpdateBackend = (*Update)(nil)

func (u *Update) status(m any) (*v1.UpdateStatus, error) {
	u.record(m)
	if u.Err != nil {
		return nil, u.Err
	}
	if u.Status == nil {
		return &v1.UpdateStatus{State: v1.UpdateState_UPDATE_STATE_IDLE, Enabled: true}, nil
	}
	return u.Status, nil
}

// Get returns Status.
func (u *Update) Get(_ context.Context, r *connect.Request[v1.GetUpdateStatusRequest]) (*connect.Response[v1.GetUpdateStatusResponse], error) {
	st, err := u.status(r.Msg)
	if err != nil {
		return nil, err
	}
	return connect.NewResponse(&v1.GetUpdateStatusResponse{Status: st}), nil
}

// Check returns Status.
func (u *Update) Check(_ context.Context, r *connect.Request[v1.CheckForUpdateRequest]) (*connect.Response[v1.CheckForUpdateResponse], error) {
	st, err := u.status(r.Msg)
	if err != nil {
		return nil, err
	}
	return connect.NewResponse(&v1.CheckForUpdateResponse{Status: st}), nil
}

// Download sets Status to DOWNLOADING and returns it.
func (u *Update) Download(_ context.Context, r *connect.Request[v1.DownloadUpdateRequest]) (*connect.Response[v1.DownloadUpdateResponse], error) {
	st, err := u.status(r.Msg)
	if err != nil {
		return nil, err
	}
	u.Status = withState(st, v1.UpdateState_UPDATE_STATE_DOWNLOADING)
	return connect.NewResponse(&v1.DownloadUpdateResponse{Status: u.Status}), nil
}

// InstallUpdate is a call of Update.Install.
type InstallUpdate struct{}

// Install returns InstallErr, or sets Status to INSTALLED and returns it.
func (u *Update) Install(_ context.Context) (*v1.UpdateStatus, error) {
	st, err := u.status(InstallUpdate{})
	if err != nil {
		return nil, err
	}
	if u.InstallErr != nil {
		return nil, u.InstallErr
	}
	u.Status = withState(st, v1.UpdateState_UPDATE_STATE_INSTALLED)
	return u.Status, nil
}

func withState(st *v1.UpdateStatus, s v1.UpdateState) *v1.UpdateStatus {
	st = proto.CloneOf(st)
	st.State = s
	return st
}

// RelaunchApp is a call of Update.Relaunch.
type RelaunchApp struct{}

// Relaunch reports Delivered.
func (u *Update) Relaunch(_ context.Context) (int, error) {
	u.record(RelaunchApp{})
	if u.Err != nil {
		return 0, u.Err
	}
	return int(u.Delivered), nil
}

// RequestRestart is a call of Update.RequestRestart.
type RequestRestart struct{}

// RequestRestart reports Delivered.
func (u *Update) RequestRestart(_ context.Context) (int, error) {
	u.record(RequestRestart{})
	if u.Err != nil {
		return 0, u.Err
	}
	return int(u.Delivered), nil
}
