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
}

// actionList is a project's actions, or all of them, or one.
type actionList struct{ Deps }

func (actionList) Normalize(*pageapi.ActionListArgs) error { return nil }

func (p actionList) Read(ctx context.Context, a pageapi.ActionListArgs) (out pageapi.ActionListResult, err error) {
	if err := p.knownProject(a.Project); err != nil {
		return out, err
	}
	project := a.Project
	if a.Action != "" {
		act, ok := p.Actions.Snapshot().Action(a.Action)
		if !ok || a.Project != "" && act.ProjectID != a.Project {
			return out, pageapi.Errorf(pageapi.NotFound, "no action with the id %q", a.Action)
		}
		project = act.ProjectID
	}
	counts := func(r action.RunRecord) bool {
		return (a.Thread == "" || r.ThreadID == a.Thread) && (a.Trigger == "" || runTrigger(r.Trigger) == a.Trigger)
	}
	out.Items, err = p.actions(ctx, project, func(o action.Action) bool { return a.Action == "" || o.ID == a.Action }, counts)
	return out, err
}

func (p actionList) Changes(a pageapi.ActionListArgs) []plugin.Change {
	return append(p.projectGone(a.Project), plugin.On(p.Bus, func(e action.Event) bool {
		if a.Action == "" {
			return changesActions(e, a.Project)
		}
		switch e := e.(type) {
		case action.Updated:
			return e.Action.ID == a.Action
		case action.Removed:
			return e.ID == a.Action
		case action.RunUpdated:
			return e.Run.ActionID == a.Action
		}
		return false
	}))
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

// actions are the ones of a project, or of all, that want takes, each with the last of its
// runs that counts.
func (d Deps) actions(ctx context.Context, projectID string, want func(action.Action) bool, counts func(action.RunRecord) bool) ([]pageapi.ProjectAction, error) {
	records, err := d.Actions.RunRecords(ctx, projectID)
	if err != nil {
		return nil, actionError(err)
	}
	var kept []action.RunRecord
	for _, r := range records {
		if counts(r) {
			kept = append(kept, r)
		}
	}
	latest := action.LatestByAction(kept)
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
		Mode: actionMode(a.InTerminal), OnWorktreeCreate: a.OnWorktreeCreate, Position: a.Position,
		CreatedAt: utc(a.CreatedAt), UpdatedAt: utc(a.UpdatedAt),
	}
	if r, ok := latest[a.ID]; ok {
		out.LastRun = runRecord(r)
	}
	return out
}

// actionMode is where an action runs.
func actionMode(inTerminal bool) pageapi.ActionRunMode {
	if inTerminal {
		return "terminal"
	}
	return "background"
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
	case refusalCode(err, nil) != pageapi.Failed:
		code = refusalCode(err, nil)
	case errors.Is(err, action.ErrNotFound):
		code = pageapi.NotFound
	case errors.Is(err, action.ErrInvalidArgument):
		code = pageapi.Invalid
	case errors.Is(err, action.ErrFailedPrecondition):
		// Well formed, but not for what it names as that is now, such as an action of another project.
		code = pageapi.NotApplicable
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
