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
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.ActionOutput, actionOutput{d}) })
}

// actionRuns are the runs that the action store remembers, without their output.
type actionRuns struct{ Deps }

func (actionRuns) Normalize(*pageapi.ActionRunsArgs) error { return nil }

func (p actionRuns) Read(_ context.Context, a pageapi.ActionRunsArgs) (pageapi.ActionRunsResult, error) {
	out := pageapi.ActionRunsResult{Items: []pageapi.ActionRun{}}
	if err := p.knownProject(a.Project); err != nil {
		return out, err
	}
	for _, r := range p.Actions.Snapshot().Runs {
		if (a.Project == "" || r.ProjectID == a.Project) && (a.Thread == "" || r.ThreadID == a.Thread) &&
			(a.Worktree == "" || r.Worktree == a.Worktree) && (a.Run == "" || r.ID == a.Run) {
			out.Items = append(out.Items, actionRun(r))
		}
	}
	if a.Run != "" && len(out.Items) == 0 {
		return out, pageapi.Errorf(pageapi.NotFound, "no run with the id %q", a.Run)
	}
	return out, nil
}

func (p actionRuns) Changes(a pageapi.ActionRunsArgs) []plugin.Change {
	return append(p.projectGone(a.Project), plugin.On(p.Bus, func(e action.Event) bool {
		switch e := e.(type) {
		case action.RunUpdated:
			return (a.Project == "" || e.Run.ProjectID == a.Project) && (a.Run == "" || e.Run.ID == a.Run)
		case action.RunRemoved:
			return a.Run == "" || e.ID == a.Run // it does not say whose it was
		}
		return false
	}))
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

// actionOutput is what a run in the background printed, and how it ended.
type actionOutput struct{ Deps }

func (actionOutput) Normalize(a *pageapi.ActionOutputArgs) error {
	if err := checkLimit(&a.Limit, runOutput, maxRunOutput); err != nil {
		return err
	}
	return wantID(a.Run, "a run's")
}

func (p actionOutput) Read(ctx context.Context, a pageapi.ActionOutputArgs) (pageapi.ActionRunText, error) {
	o, err := p.Actions.Output(ctx, a.Run, action.OutputOptions{Limit: a.Limit, Before: int64(a.Before)})
	if errors.Is(err, action.ErrFailedPrecondition) {
		r, _ := p.Actions.Snapshot().Run(a.Run)
		return pageapi.ActionRunText{}, pageapi.Errorf(pageapi.NotApplicable, "the run prints to its terminal: read terminal.text with the id %q", r.TerminalID)
	}
	if err != nil {
		return pageapi.ActionRunText{}, actionError(err)
	}
	out := pageapi.ActionRunText{Text: o.Text, Start: int(o.Start), End: int(o.End)}
	if o.Start > o.First {
		out.Before = out.Start
	}
	if r, ok := p.Actions.Snapshot().Run(a.Run); ok && r.Finished() {
		code := r.ExitCode
		out.ExitCode = &code
	}
	return out, nil
}

func (p actionOutput) Changes(a pageapi.ActionOutputArgs) []plugin.Change {
	return []plugin.Change{
		plugin.On(p.Bus, func(e action.RunOutput) bool { return e.RunID == a.Run }),
		plugin.On(p.Bus, func(e action.Event) bool { return changesRun(e, a.Run) }),
	}
}
