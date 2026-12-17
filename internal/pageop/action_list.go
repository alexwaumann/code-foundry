package pageop

import (
	"context"
	"errors"

	"github.com/alexwaumann/code-foundry/internal/store/action"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.ActionList, actionList{d}) })
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.ActionGet, actionGet{d}) })
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.ActionLast, actionLast{d}) })
}

// actionList is a project's actions, or all of them.
type actionList struct{ Deps }

func (actionList) Normalize(*pageapi.ActionListArgs) error { return nil }

func (p actionList) Read(ctx context.Context, a pageapi.ActionListArgs) (out pageapi.ActionListResult, err error) {
	if err := p.knownProject(a.ProjectID); err != nil {
		return out, err
	}
	out.Actions, err = p.actions(ctx, a.ProjectID, func(action.Action) bool { return true })
	return out, err
}

func (p actionList) Changes(a pageapi.ActionListArgs) []plugin.Change {
	return append(p.projectGone(a.ProjectID), plugin.On(p.Bus, func(e action.Event) bool { return changesActions(e, a.ProjectID) }))
}

// actionGet is one action.
type actionGet struct{ Deps }

func (actionGet) Normalize(a *pageapi.ActionTarget) error { return wantID(a.ID, "an action's") }

func (p actionGet) Read(ctx context.Context, a pageapi.ActionTarget) (pageapi.ProjectAction, error) {
	act, ok := p.Actions.Snapshot().Action(a.ID)
	if ok {
		out, err := p.actions(ctx, act.ProjectID, func(o action.Action) bool { return o.ID == a.ID })
		if err != nil || len(out) == 1 {
			return append(out, pageapi.ProjectAction{})[0], err
		}
	}
	return pageapi.ProjectAction{}, pageapi.Errorf(pageapi.NotFound, "no action with the id %q", a.ID)
}

func (p actionGet) Changes(a pageapi.ActionTarget) []plugin.Change {
	return []plugin.Change{plugin.On(p.Bus, func(e action.Event) bool {
		switch e := e.(type) {
		case action.Updated:
			return e.Action.ID == a.ID
		case action.Removed:
			return e.ID == a.ID
		case action.RunUpdated:
			return e.Run.ActionID == a.ID
		}
		return false
	})}
}

// actionLast is the action that a thread's card offers.
type actionLast struct{ Deps }

func (actionLast) Normalize(a *pageapi.ActionLastArgs) error {
	return wantID(a.ProjectID, "a project's")
}

func (p actionLast) Read(ctx context.Context, a pageapi.ActionLastArgs) (pageapi.OfferedAction, error) {
	out := pageapi.OfferedAction{}
	if err := p.knownProject(a.ProjectID); err != nil {
		return out, err
	}
	records, err := p.Actions.RunRecords(ctx, a.ProjectID)
	if err != nil {
		return out, actionError(err)
	}
	pick := action.PickAction(p.Actions.Snapshot().ForProject(a.ProjectID), records, a.ThreadID)
	out.Source = pageapi.OfferedActionSource(pick.Source.String())
	if pick.Source != action.PickNone {
		act := projectAction(pick.Action, action.LatestByAction(records))
		out.Action = &act
	}
	if pick.Last.RunID != "" {
		out.LastRun = runRecord(pick.Last)
	}
	return out, nil
}

func (p actionLast) Changes(a pageapi.ActionLastArgs) []plugin.Change {
	return append(p.projectGone(a.ProjectID), plugin.On(p.Bus, func(e action.Event) bool { return changesActions(e, a.ProjectID) }))
}

// changesActions reports whether e can change a project's actions or when they last ran, or
// those of every project if projectID is empty.
func changesActions(e action.Event, projectID string) bool {
	switch e := e.(type) {
	case action.Updated:
		return projectID == "" || e.Action.ProjectID == projectID
	case action.Removed:
		return true // it does not say whose it was
	case action.RunUpdated:
		return projectID == "" || e.Run.ProjectID == projectID
	}
	return false
}

// actions are the ones of a project, or of all, that want takes.
func (d Deps) actions(ctx context.Context, projectID string, want func(action.Action) bool) ([]pageapi.ProjectAction, error) {
	records, err := d.Actions.RunRecords(ctx, projectID)
	if err != nil {
		return nil, actionError(err)
	}
	latest := action.LatestByAction(records)
	out := []pageapi.ProjectAction{}
	for _, a := range d.Actions.Snapshot().ForProject(projectID) {
		if want(a) {
			out = append(out, projectAction(a, latest))
		}
	}
	return out, nil
}

func projectAction(a action.Action, latest map[string]action.RunRecord) pageapi.ProjectAction {
	out := pageapi.ProjectAction{
		ID: a.ID, ProjectID: a.ProjectID, Name: a.Name, Command: a.Command, Icon: pageapi.ActionIcon(a.Icon),
		InTerminal: a.InTerminal, OnWorktreeCreate: a.OnWorktreeCreate, Position: a.Position,
		CreatedAt: utc(a.CreatedAt), UpdatedAt: utc(a.UpdatedAt),
	}
	if r, ok := latest[a.ID]; ok {
		out.LastRun = runRecord(r)
	}
	return out
}

func runRecord(r action.RunRecord) *pageapi.ActionRunRecord {
	return &pageapi.ActionRunRecord{
		RunID: r.RunID, ActionID: r.ActionID, ProjectID: r.ProjectID, ThreadID: r.ThreadID,
		Mode: pageapi.ActionRunMode(r.Mode.String()), Trigger: runTrigger(r.Trigger), StartedAt: utc(r.StartedAt),
	}
}

func runTrigger(t action.Trigger) pageapi.ActionRunTrigger {
	if t == action.TriggerWorktreeCreate {
		return "worktree-create"
	}
	return "user"
}

// actionError is an error of the action store with the code a page gets.
func actionError(err error) error {
	code := pageapi.Failed
	switch {
	case errors.Is(err, action.ErrNotFound):
		code = pageapi.NotFound
	case errors.Is(err, action.ErrInvalidArgument), errors.Is(err, action.ErrFailedPrecondition):
		code = pageapi.Invalid
	case errors.Is(err, action.ErrClosed):
		code = pageapi.Unavailable
	case errors.Is(err, context.DeadlineExceeded):
		code = pageapi.Timeout
	}
	return &pageapi.Error{Code: code, Err: err}
}

// wantID is an error for the id of whose thing, if there is none.
func wantID(id, whose string) error {
	if id == "" {
		return errors.New("expected " + whose + " id")
	}
	return nil
}

// knownProject is an error for the id of no project. An empty one stands for all of them.
func (d Deps) knownProject(id string) error {
	if id == "" {
		return nil
	}
	if _, ok := d.Git.GitStatus(id); !ok {
		return pageapi.Errorf(pageapi.NotFound, "no project with the id %q", id)
	}
	return nil
}

// projectGone changes when the project that knownProject was asked about comes or goes, and at
// little else.
func (d Deps) projectGone(id string) []plugin.Change {
	if id == "" {
		return nil
	}
	return []plugin.Change{plugin.On(d.Bus, func(e project.Event) bool {
		switch e := e.(type) {
		case project.ProjectUpdated:
			return e.Project.ID == id
		case project.ProjectRemoved:
			return e.ID == id
		}
		return false
	})}
}
