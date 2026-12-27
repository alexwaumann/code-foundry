package commandtest

import (
	"context"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
)

// Dictation is a fake command.DictationBackend. Every call is recorded and returns
// Snapshot; Err, when set, is returned instead.
type Dictation struct {
	Calls
	Err      error
	Snapshot *v1.DictationSnapshot
	// Learned is what Learn answers.
	Learned []command.LearnedDictationTerm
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

// LearnDictation is a call of Dictation.Learn.
type LearnDictation struct {
	Texts []command.DictationCorrection
}

// Learn records the call and answers Learned.
func (d *Dictation) Learn(_ context.Context, texts []command.DictationCorrection) []command.LearnedDictationTerm {
	d.record(LearnDictation{texts})
	return d.Learned
}

// UnlearnDictation is a call of Dictation.Unlearn.
type UnlearnDictation struct {
	Learned []command.LearnedDictationTerm
}

// Unlearn records the call and answers that it took all of it back.
func (d *Dictation) Unlearn(_ context.Context, learned []command.LearnedDictationTerm) (int, error) {
	d.record(UnlearnDictation{learned})
	if d.Err != nil {
		return 0, d.Err
	}
	return len(learned), nil
}
