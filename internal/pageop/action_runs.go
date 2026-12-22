package pageop

import (
	"context"
	"errors"

	"github.com/alexwaumann/code-foundry/internal/store/action"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.ActionRuns, actionRuns{d}) })
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.ActionRunGet, actionRunGet{d}) })
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.ActionRunOutput, actionRunOutput{d}) })
}

// actionRuns are the runs that the action store remembers, without their output.
type actionRuns struct{ Deps }

func (actionRuns) Normalize(*pageapi.ActionListArgs) error { return nil }

func (p actionRuns) Read(_ context.Context, a pageapi.ActionListArgs) (pageapi.ActionRunsResult, error) {
	out := pageapi.ActionRunsResult{Items: []pageapi.ActionRun{}}
	if err := p.knownProject(a.Project); err != nil {
		return out, err
	}
	for _, r := range p.Actions.Snapshot().Runs {
		if a.Project == "" || r.ProjectID == a.Project {
			out.Items = append(out.Items, actionRun(r))
		}
	}
	return out, nil
}

func (p actionRuns) Changes(a pageapi.ActionListArgs) []plugin.Change {
	return append(p.projectGone(a.Project), plugin.On(p.Bus, func(e action.Event) bool {
		switch e := e.(type) {
		case action.RunUpdated:
			return a.Project == "" || e.Run.ProjectID == a.Project
		case action.RunRemoved:
			return true // it does not say whose it was
		}
		return false
	}))
}

// actionRunGet is one run.
type actionRunGet struct{ Deps }

func (actionRunGet) Normalize(a *pageapi.ActionRunTarget) error { return wantID(a.ID, "a run's") }

func (p actionRunGet) Read(_ context.Context, a pageapi.ActionRunTarget) (pageapi.ActionRun, error) {
	r, ok := p.Actions.Snapshot().Run(a.ID)
	if !ok {
		return pageapi.ActionRun{}, pageapi.Errorf(pageapi.NotFound, "no run with the id %q", a.ID)
	}
	return actionRun(r), nil
}

func (p actionRunGet) Changes(a pageapi.ActionRunTarget) []plugin.Change {
	return []plugin.Change{plugin.On(p.Bus, func(e action.Event) bool { return changesRun(e, a.ID) })}
}

func changesRun(e action.Event, id string) bool {
	switch e := e.(type) {
	case action.RunUpdated:
		return e.Run.ID == id
	case action.RunRemoved:
		return e.ID == id
	}
	return false
}

func actionRun(r action.Run) pageapi.ActionRun {
	out := pageapi.ActionRun{
		ID: r.ID, ActionID: r.ActionID, ActionName: r.ActionName, Command: r.Command, ProjectID: r.ProjectID, ThreadID: r.ThreadID,
		WorktreePath: r.Worktree, Mode: pageapi.ActionRunMode(r.Mode.String()), TerminalID: r.TerminalID, State: runState(r),
		StartedAt: utc(r.StartedAt), Trigger: runTrigger(r.Trigger), Ports: orEmpty(r.Ports),
	}
	if r.Finished() {
		out.ExitCode, out.EndedAt = &r.ExitCode, utc(r.FinishedAt)
	}
	return out
}

// runState is how a run goes or went, for everything that shows one.
func runState(r action.Run) pageapi.ActionRunState {
	switch {
	case !r.Finished():
		return pageapi.ActionRunRunning
	case r.ExitCode == 0:
		return pageapi.ActionRunDone
	}
	return pageapi.ActionRunFailed
}

// The bytes of a run's output that a read gives.
const (
	runOutput    = 16 << 10
	maxRunOutput = action.DefaultOutputLimit
)

// actionRunOutput is what a run in the background printed.
type actionRunOutput struct{ Deps }

func (actionRunOutput) Normalize(a *pageapi.ActionRunOutputArgs) error {
	if err := checkLimit(&a.Limit, runOutput, maxRunOutput); err != nil {
		return err
	}
	return wantID(a.ID, "a run's")
}

func (p actionRunOutput) Read(ctx context.Context, a pageapi.ActionRunOutputArgs) (pageapi.ActionRunText, error) {
	o, err := p.Actions.Output(ctx, a.ID, action.OutputOptions{Limit: a.Limit, Before: int64(a.Before)})
	if errors.Is(err, action.ErrFailedPrecondition) {
		r, _ := p.Actions.Snapshot().Run(a.ID)
		return pageapi.ActionRunText{}, pageapi.Errorf(pageapi.Invalid, "the run prints to its terminal: read terminal.text with the id %q", r.TerminalID)
	}
	if err != nil {
		return pageapi.ActionRunText{}, actionError(err)
	}
	out := pageapi.ActionRunText{Text: o.Text, Start: int(o.Start), End: int(o.End)}
	if o.Start > o.First {
		out.Before = out.Start
	}
	return out, nil
}

func (p actionRunOutput) Changes(a pageapi.ActionRunOutputArgs) []plugin.Change {
	return []plugin.Change{
		plugin.On(p.Bus, func(e action.RunOutput) bool { return e.RunID == a.ID }),
		plugin.On(p.Bus, func(e action.Event) bool { return changesRun(e, a.ID) }),
	}
}
