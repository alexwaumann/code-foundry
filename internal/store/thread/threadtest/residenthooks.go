package threadtest

import (
	"context"

	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

// SetCreateDefaults records the create defaults (thread.Manager.SetCreateDefaults);
// Create applies them like the store does.
func (f *Fake) SetCreateDefaults(fn thread.CreateDefaultsFunc) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.createDefaults = fn
}

// SetResidentTools records a resident's rules (thread.Manager.SetResidentTools);
// ResidentTools returns them.
func (f *Fake) SetResidentTools(name string, t thread.ResidentTools) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.residentTools == nil {
		f.residentTools = map[string]thread.ResidentTools{}
	}
	f.residentTools[name] = t
}

// ResidentTools are the rules SetResidentTools set for name.
func (f *Fake) ResidentTools(name string) thread.ResidentTools {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.residentTools[name]
}

// applyCreateDefaults fills o's open model and effort from the create defaults when a
// thread creates it, like the store's Create. Called without f.mu.
func (f *Fake) applyCreateDefaults(ctx context.Context, o *thread.CreateOptions) {
	f.mu.Lock()
	fn := f.createDefaults
	f.mu.Unlock()
	if fn == nil || o.CreatedBy == "" {
		return
	}
	needModel, needEffort := o.Model == "" || o.ModelDefaulted, o.Effort == "" || o.EffortDefaulted
	if !needModel && !needEffort {
		return
	}
	model, effort := fn(ctx, o.CreatedBy, needModel, needEffort)
	if needModel && model != "" {
		o.Model = model
	}
	if needEffort && effort != "" {
		o.Effort = effort
	}
}

// SetResidentWakeNote records a resident's wake note (thread.Manager.SetResidentWakeNote);
// WakeNote calls it.
func (f *Fake) SetResidentWakeNote(name string, fn thread.WakeNoteFunc) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.wakeNotes == nil {
		f.wakeNotes = map[string]thread.WakeNoteFunc{}
	}
	if fn == nil {
		delete(f.wakeNotes, name)
		return
	}
	f.wakeNotes[name] = fn
}

// WakeNote is the wake note of resident name for a wake about the threads about; "" when
// it has none.
func (f *Fake) WakeNote(name string, about []string) string {
	f.mu.Lock()
	fn := f.wakeNotes[name]
	f.mu.Unlock()
	if fn == nil {
		return ""
	}
	return fn(about)
}

// SetResidentGate records a resident's gate (thread.Manager.SetResidentGate); Send
// consults it.
func (f *Fake) SetResidentGate(name string, fn thread.ResidentGateFunc) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.gates == nil {
		f.gates = map[string]thread.ResidentGateFunc{}
	}
	if fn == nil {
		delete(f.gates, name)
		return
	}
	f.gates[name] = fn
}

// ResidentGate is the gate of resident name, nil when it has none.
func (f *Fake) ResidentGate(name string) thread.ResidentGateFunc {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.gates[name]
}

// refuseResidentOff is the gate's refusal for thread id when it is a resident whose gate
// refuses, as the store's. The gate runs without f.mu.
func (f *Fake) refuseResidentOff(id string) error {
	f.mu.Lock()
	var fn thread.ResidentGateFunc
	if s, err := f.get(id); err == nil && s.Kind == thread.KindResident {
		fn = f.gates[s.ResidentName]
	}
	f.mu.Unlock()
	if fn == nil {
		return nil
	}
	return fn()
}
