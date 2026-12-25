// Package actiontest provides an in-memory action.Store for tests of code that consumes
// actions (API handlers). Nothing runs: Run records its options and returns a run the
// test finishes with Finish.
package actiontest

import (
	"cmp"
	"context"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/store/action"
)

// Fake implements action.Store.
type Fake struct {
	bus *bus.Bus
	// Err, when set, is returned by every mutation and Run.
	Err error

	mu      sync.Mutex
	next    int
	actions []action.Action
	runs    []action.Run
	done    map[string]chan struct{}
	// Ran records Run's options in order.
	ran []action.RunOptions
	// stopped records StopRun's run ids in order.
	stopped []string
}

var _ action.Store = (*Fake)(nil)

// New returns an empty fake publishing on b (a private bus if nil).
func New(b *bus.Bus) *Fake {
	if b == nil {
		b = bus.New()
	}
	return &Fake{bus: b, done: map[string]chan struct{}{}}
}

// Snapshot implements action.Store.
func (f *Fake) Snapshot() *action.Snapshot {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.snapshot()
}

func (f *Fake) snapshot() *action.Snapshot {
	as := slices.Clone(f.actions)
	slices.SortFunc(as, func(a, b action.Action) int {
		return cmp.Or(cmp.Compare(a.ProjectID, b.ProjectID), cmp.Compare(a.Position, b.Position))
	})
	rs := make([]action.Run, len(f.runs))
	for i, r := range f.runs {
		r.Output = ""
		rs[len(f.runs)-1-i] = r
	}
	return &action.Snapshot{Actions: as, Runs: rs}
}

func (f *Fake) id(prefix string) string {
	f.next++
	return prefix + strconv.Itoa(f.next)
}

// Create implements action.Store (no validation beyond a name clash).
func (f *Fake) Create(_ context.Context, o action.CreateOptions) (action.Action, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.Err != nil {
		return action.Action{}, f.Err
	}
	n := 0
	for _, a := range f.actions {
		if a.ProjectID == o.ProjectID {
			if strings.EqualFold(a.Name, o.Name) {
				return action.Action{}, fmt.Errorf("%w: name %q taken", action.ErrFailedPrecondition, o.Name)
			}
			n++
		}
	}
	a := action.Action{
		ID: f.id("a-"), ProjectID: o.ProjectID, Name: o.Name, Command: o.Command, Icon: cmp.Or(o.Icon, action.IconPlay),
		InTerminal: o.InTerminal, OnWorktreeCreate: o.OnWorktreeCreate, Position: n, CreatedAt: time.Now(), UpdatedAt: time.Now(),
	}
	f.actions = append(f.actions, a)
	bus.Publish[action.Event](f.bus, action.Updated{Action: a})
	return a, nil
}

// Update implements action.Store (Position is ignored).
func (f *Fake) Update(_ context.Context, o action.UpdateOptions) (action.Action, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.Err != nil {
		return action.Action{}, f.Err
	}
	i := slices.IndexFunc(f.actions, func(a action.Action) bool { return a.ID == o.ID })
	if i < 0 {
		return action.Action{}, fmt.Errorf("%w: no action %q", action.ErrNotFound, o.ID)
	}
	a := &f.actions[i]
	set := func(dst *string, src *string) {
		if src != nil {
			*dst = *src
		}
	}
	set(&a.Name, o.Name)
	set(&a.Command, o.Command)
	set(&a.Icon, o.Icon)
	if o.InTerminal != nil {
		a.InTerminal = *o.InTerminal
	}
	if o.OnWorktreeCreate != nil {
		a.OnWorktreeCreate = *o.OnWorktreeCreate
	}
	bus.Publish[action.Event](f.bus, action.Updated{Action: *a})
	return *a, nil
}

// Delete implements action.Store.
func (f *Fake) Delete(_ context.Context, id string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.Err != nil {
		return f.Err
	}
	i := slices.IndexFunc(f.actions, func(a action.Action) bool { return a.ID == id })
	if i < 0 {
		return fmt.Errorf("%w: no action %q", action.ErrNotFound, id)
	}
	f.actions = slices.Delete(f.actions, i, i+1)
	bus.Publish[action.Event](f.bus, action.Removed{ID: id})
	return nil
}

// Run implements action.Store: it resolves the action by id, else by name in o.ProjectID,
// records o, and returns a running run (ModeBackground unless o.Mode says otherwise).
func (f *Fake) Run(_ context.Context, o action.RunOptions) (action.Run, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.Err != nil {
		return action.Run{}, f.Err
	}
	a, err := f.snapshot().Resolve(o.ProjectID, o.Action)
	if err != nil {
		return action.Run{}, err
	}
	f.ran = append(f.ran, o)
	r := action.Run{
		ID: f.id("r-"), ActionID: a.ID, ActionName: a.Name, Command: a.Command, ProjectID: a.ProjectID,
		ThreadID: o.ThreadID, Worktree: o.Worktree, Mode: cmp.Or(o.Mode, action.ModeBackground),
		Trigger: action.TriggerUser, State: action.RunRunning, StartedAt: time.Now(),
	}
	if r.Mode == action.ModeTerminal {
		r.TerminalID = "t-" + r.ID
	}
	f.runs = append(f.runs, r)
	f.done[r.ID] = make(chan struct{})
	bus.Publish[action.Event](f.bus, action.RunUpdated{Run: r})
	return r, nil
}

// SetTrigger makes a run one that started for another reason than the user, as a new worktree's
// run does.
func (f *Fake) SetTrigger(runID string, t action.Trigger) {
	f.mu.Lock()
	defer f.mu.Unlock()
	for i := range f.runs {
		if f.runs[i].ID == runID {
			f.runs[i].Trigger = t
		}
	}
}

// Ran returns the options Run was called with.
func (f *Fake) Ran() []action.RunOptions {
	f.mu.Lock()
	defer f.mu.Unlock()
	return slices.Clone(f.ran)
}

// Print sets what run id has printed, publishing RunOutput.
func (f *Fake) Print(id, output string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	i := slices.IndexFunc(f.runs, func(r action.Run) bool { return r.ID == id })
	if i < 0 {
		return fmt.Errorf("%w: no run %q (code-foundry action runs)", action.ErrNotFound, id)
	}
	f.runs[i].Output = output
	bus.Publish(f.bus, action.RunOutput{RunID: id})
	return nil
}

// Forget drops run id, publishing RunRemoved.
func (f *Fake) Forget(id string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.runs = slices.DeleteFunc(f.runs, func(r action.Run) bool { return r.ID == id })
	bus.Publish[action.Event](f.bus, action.RunRemoved{ID: id})
}

// Finish ends run id with code and output, publishing RunUpdated and RunFinished.
func (f *Fake) Finish(id string, code int, output string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	i := slices.IndexFunc(f.runs, func(r action.Run) bool { return r.ID == id })
	if i < 0 {
		return fmt.Errorf("%w: no run %q (code-foundry action runs)", action.ErrNotFound, id)
	}
	r := &f.runs[i]
	r.State, r.ExitCode, r.Output, r.FinishedAt = action.RunExited, code, output, time.Now()
	close(f.done[id])
	pub := *r
	pub.Output = ""
	bus.Publish[action.Event](f.bus, action.RunUpdated{Run: pub})
	bus.Publish[action.Event](f.bus, action.RunFinished{
		RunID: r.ID, ActionID: r.ActionID, ActionName: r.ActionName, ProjectID: r.ProjectID, ThreadID: r.ThreadID,
		TerminalID: r.TerminalID, Mode: r.Mode, Trigger: r.Trigger, ExitCode: code,
	})
	return nil
}

// StopRun implements action.Store: a running run finishes at once with code 143 (128 +
// SIGTERM). The ids are recorded (Stopped).
func (f *Fake) StopRun(_ context.Context, id string) (action.Run, error) {
	f.mu.Lock()
	i := slices.IndexFunc(f.runs, func(r action.Run) bool { return r.ID == id })
	if i < 0 {
		f.mu.Unlock()
		return action.Run{}, fmt.Errorf("%w: no run %q (code-foundry action runs)", action.ErrNotFound, id)
	}
	f.stopped = append(f.stopped, id)
	running := f.runs[i].State == action.RunRunning
	f.mu.Unlock()
	if running {
		if err := f.Finish(id, 128+15, ""); err != nil {
			return action.Run{}, err
		}
	}
	return f.GetRun(context.Background(), id)
}

// Stopped returns the run ids StopRun was called with.
func (f *Fake) Stopped() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return slices.Clone(f.stopped)
}

// GetRun implements action.Store.
func (f *Fake) GetRun(_ context.Context, id string) (action.Run, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	i := slices.IndexFunc(f.runs, func(r action.Run) bool { return r.ID == id })
	if i < 0 {
		return action.Run{}, fmt.Errorf("%w: no run %q (code-foundry action runs)", action.ErrNotFound, id)
	}
	return f.runs[i], nil
}

// Output implements action.Store: the end of the output, cut anywhere.
func (f *Fake) Output(ctx context.Context, id string, o action.OutputOptions) (action.Output, error) {
	r, err := f.GetRun(ctx, id)
	if err != nil {
		return action.Output{}, err
	}
	if r.Mode == action.ModeTerminal {
		return action.Output{}, fmt.Errorf("%w: run %q prints to its terminal %s", action.ErrFailedPrecondition, id, r.TerminalID)
	}
	end := int64(len(r.Output))
	if o.Before > 0 {
		end = min(o.Before, end)
	}
	start := int64(0)
	if o.Limit > 0 {
		start = max(end-int64(o.Limit), 0)
	}
	return action.Output{Text: r.Output[start:end], Start: start, End: end}, nil
}

// Wait implements action.Store.
func (f *Fake) Wait(ctx context.Context, id string) (action.Run, error) {
	f.mu.Lock()
	done, ok := f.done[id]
	f.mu.Unlock()
	if !ok {
		return action.Run{}, fmt.Errorf("%w: no run %q (code-foundry action runs)", action.ErrNotFound, id)
	}
	select {
	case <-done:
		return f.GetRun(ctx, id)
	case <-ctx.Done():
		return action.Run{}, ctx.Err()
	}
}

// RunRecords implements action.Store: a record of every run Run started, newest first.
func (f *Fake) RunRecords(_ context.Context, projectID string) ([]action.RunRecord, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	var out []action.RunRecord
	for i := len(f.runs) - 1; i >= 0; i-- {
		r := f.runs[i]
		if projectID == "" || r.ProjectID == projectID {
			out = append(out, action.RunRecord{RunID: r.ID, ActionID: r.ActionID, ProjectID: r.ProjectID, ThreadID: r.ThreadID,
				Mode: r.Mode, Trigger: r.Trigger, StartedAt: r.StartedAt})
		}
	}
	return out, nil
}
