package commandtest

import (
	"cmp"
	"context"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
)

// RemovalPlan answers Removal, or RemovalErr.
func (f *Project) RemovalPlan(_ context.Context, id string) (command.ProjectRemoval, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.RemovalErr != nil {
		return command.ProjectRemoval{}, f.RemovalErr
	}
	p := f.Removal
	p.Name = cmp.Or(p.Name, id)
	return p, nil
}

// RemovedStands answers RemovedWhere for the part, as the removal left it when not in it.
func (f *Project) RemovedStands(_ context.Context, p undo.Part) (undo.Where, string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if w, ok := f.RemovedWhere[p.ID]; ok {
		return w, "changed in the test"
	}
	return undo.AsLeft, ""
}

// RestoreRemoved records the part, which then stands as before.
func (f *Project) RestoreRemoved(_ context.Context, p undo.Part) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.Err != nil {
		return f.Err
	}
	if err := f.RestoreRefused[p.ID]; err != nil {
		return err
	}
	f.Restored = append(f.Restored, p)
	if f.RemovedWhere == nil {
		f.RemovedWhere = map[string]undo.Where{}
	}
	f.RemovedWhere[p.ID] = undo.AsBefore
	return nil
}

// FinishRemoved records the part.
func (f *Project) FinishRemoved(_ context.Context, p undo.Part) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.Finished = append(f.Finished, p)
}
