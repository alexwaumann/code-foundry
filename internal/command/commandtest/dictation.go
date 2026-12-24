package commandtest

import (
	"context"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
)

// Dictation is a fake command.DictationBackend. Every call is recorded and returns
// Snapshot (Start returns SessionID); Err, when set, is returned instead.
type Dictation struct {
	Calls
	Err       error
	Snapshot  *v1.DictationSnapshot
	SessionID string
}

var _ command.DictationBackend = (*Dictation)(nil)

// DownloadDictationModel is a call of Dictation.Download.
type DownloadDictationModel struct{}

// Download records the call.
func (d *Dictation) Download(_ context.Context) (*v1.DictationSnapshot, error) {
	d.record(DownloadDictationModel{})
	if d.Err != nil {
		return nil, d.Err
	}
	return d.Snapshot, nil
}

// CancelDictationDownload is a call of Dictation.CancelDownload.
type CancelDictationDownload struct{}

// CancelDownload records the call.
func (d *Dictation) CancelDownload(_ context.Context) (*v1.DictationSnapshot, error) {
	d.record(CancelDictationDownload{})
	if d.Err != nil {
		return nil, d.Err
	}
	return d.Snapshot, nil
}

// RemoveDictationModel is a call of Dictation.RemoveModel.
type RemoveDictationModel struct{}

// RemoveModel records the call.
func (d *Dictation) RemoveModel(_ context.Context) (*v1.DictationSnapshot, error) {
	d.record(RemoveDictationModel{})
	if d.Err != nil {
		return nil, d.Err
	}
	return d.Snapshot, nil
}

// Start records the call and returns SessionID.
func (d *Dictation) Start(_ context.Context, r *connect.Request[v1.StartDictationRequest]) (*connect.Response[v1.StartDictationResponse], error) {
	d.record(r.Msg)
	if d.Err != nil {
		return nil, d.Err
	}
	return connect.NewResponse(&v1.StartDictationResponse{SessionId: d.SessionID}), nil
}

// Stop records the call.
func (d *Dictation) Stop(_ context.Context, r *connect.Request[v1.StopDictationRequest]) (*connect.Response[v1.StopDictationResponse], error) {
	d.record(r.Msg)
	if d.Err != nil {
		return nil, d.Err
	}
	return connect.NewResponse(&v1.StopDictationResponse{}), nil
}

// AddDictationTerm is a call of Dictation.AddTerm.
type AddDictationTerm struct {
	Term *v1.DictationTerm
}

// AddTerm records the call.
func (d *Dictation) AddTerm(_ context.Context, term *v1.DictationTerm) error {
	d.record(AddDictationTerm{term})
	if d.Err != nil {
		return d.Err
	}
	return nil
}

// EditDictationTerm is a call of Dictation.EditTerm.
type EditDictationTerm struct {
	Spelling     string
	Term         *v1.DictationTerm
	KeepMisheard bool
}

// EditTerm records the call.
func (d *Dictation) EditTerm(_ context.Context, spelling string, term *v1.DictationTerm, keepMisheard bool) error {
	d.record(EditDictationTerm{spelling, term, keepMisheard})
	if d.Err != nil {
		return d.Err
	}
	return nil
}

// RemoveDictationTerm is a call of Dictation.RemoveTerm.
type RemoveDictationTerm struct {
	Spelling string
}

// RemoveTerm records the call.
func (d *Dictation) RemoveTerm(_ context.Context, spelling string) error {
	d.record(RemoveDictationTerm{spelling})
	if d.Err != nil {
		return d.Err
	}
	return nil
}
