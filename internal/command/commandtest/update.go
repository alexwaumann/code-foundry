package commandtest

import (
	"context"

	"google.golang.org/protobuf/proto"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
)

// Update is a fake command.UpdateBackend. Every call returns Current (Download moves it
// to DOWNLOADING first, Install to INSTALLED); Err, when set, is returned instead, and
// InstallErr fails Install alone. Relaunch and RequestRestart report Delivered.
type Update struct {
	Calls
	Err        error
	InstallErr error
	Current    *v1.UpdateStatus
	Delivered  int32
}

var _ command.UpdateBackend = (*Update)(nil)

func (u *Update) status(m any) (*v1.UpdateStatus, error) {
	u.record(m)
	if u.Err != nil {
		return nil, u.Err
	}
	if u.Current == nil {
		return &v1.UpdateStatus{State: v1.UpdateState_UPDATE_STATE_IDLE, Enabled: true}, nil
	}
	return u.Current, nil
}

// GetStatus is a call of Update.Status.
type GetStatus struct{}

// Status returns Current; nil when Err is set.
func (u *Update) Status() *v1.UpdateStatus {
	st, _ := u.status(GetStatus{})
	return st
}

// CheckUpdate is a call of Update.Check.
type CheckUpdate struct{}

// Check returns Current.
func (u *Update) Check(context.Context) (*v1.UpdateStatus, error) {
	return u.status(CheckUpdate{})
}

// DownloadUpdate is a call of Update.Download.
type DownloadUpdate struct{}

// Download sets Current to DOWNLOADING and returns it.
func (u *Update) Download(context.Context) (*v1.UpdateStatus, error) {
	st, err := u.status(DownloadUpdate{})
	if err != nil {
		return nil, err
	}
	u.Current = withState(st, v1.UpdateState_UPDATE_STATE_DOWNLOADING)
	return u.Current, nil
}

// InstallUpdate is a call of Update.Install.
type InstallUpdate struct{}

// Install returns InstallErr, or sets Current to INSTALLED and returns it.
func (u *Update) Install(_ context.Context) (*v1.UpdateStatus, error) {
	st, err := u.status(InstallUpdate{})
	if err != nil {
		return nil, err
	}
	if u.InstallErr != nil {
		return nil, u.InstallErr
	}
	u.Current = withState(st, v1.UpdateState_UPDATE_STATE_INSTALLED)
	return u.Current, nil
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
