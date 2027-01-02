package commandtest

import (
	"context"
	"strconv"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
)

// Dictation is a fake command.DictationBackend. Every call is recorded and returns
// Snapshot; Err, when set, is returned instead.
type Dictation struct {
	Calls
	Err      error
	Snapshot *v1.DictationSnapshot
	// Learned is what Learn answers.
	Learned []command.LearnedDictationTerm
	// Where is what LearnStands and RemoveStands answer.
	Where undo.Where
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

// RemoveTerm records the call, and an undo of one part whose data is the spelling, as the store
// does: pending before the act.
func (d *Dictation) RemoveTerm(ctx context.Context, spelling string) error {
	d.record(RemoveDictationTerm{spelling})
	if d.Err != nil {
		return d.Err
	}
	part := undo.Part{ID: "1", Data: []byte(`"` + spelling + `"`)}
	if err := undo.RecordPending(ctx, part); err != nil {
		return err
	}
	undo.Happened(ctx, part)
	return nil
}

// LearnDictation is a call of Dictation.Learn.
type LearnDictation struct {
	Texts []command.DictationCorrection
}

// Learn records the call and answers Learned, with an undo of a part for each, whose data is its
// spelling, as the store records it: pending before the act.
func (d *Dictation) Learn(ctx context.Context, texts []command.DictationCorrection) []command.LearnedDictationTerm {
	d.record(LearnDictation{texts})
	var parts []undo.Part
	for i, l := range d.Learned {
		parts = append(parts, undo.Part{ID: strconv.Itoa(i + 1), Data: []byte(`"` + l.After.Term + `"`)})
	}
	if len(parts) > 0 && undo.RecordPending(ctx, parts...) == nil {
		undo.Happened(ctx, parts...)
	}
	return d.Learned
}

// UndoDictation is a call of one of the undo methods, with the part's id.
type UndoDictation struct {
	Method, Part string
}

// LearnStands records the call and answers Where.
func (d *Dictation) LearnStands(p undo.Part) (undo.Where, string) {
	d.record(UndoDictation{"LearnStands", p.ID})
	return d.Where, ""
}

// Unlearn records the call.
func (d *Dictation) Unlearn(_ context.Context, p undo.Part) error {
	d.record(UndoDictation{"Unlearn", p.ID})
	return d.Err
}

// LearnedSpelling is the part's data, a JSON string.
func (d *Dictation) LearnedSpelling(p undo.Part) (string, error) {
	return strconv.Unquote(string(p.Data))
}

// RemoveStands records the call and answers Where.
func (d *Dictation) RemoveStands(p undo.Part) (undo.Where, string) {
	d.record(UndoDictation{"RemoveStands", p.ID})
	return d.Where, ""
}

// RestoreTerm records the call.
func (d *Dictation) RestoreTerm(_ context.Context, p undo.Part) error {
	d.record(UndoDictation{"RestoreTerm", p.ID})
	return d.Err
}

// RemovedSpelling is the part's data, a JSON string.
func (d *Dictation) RemovedSpelling(p undo.Part) (string, error) {
	return strconv.Unquote(string(p.Data))
}
