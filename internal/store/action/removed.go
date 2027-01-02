package action

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/store/undo"
)

// Held actions. project.remove forgets a project's actions (ProjectRemoved), and its undo keeps
// each one, whole, in a part of its own (ActionPart), under the undo's id: a project added
// again meanwhile starts with none, and the undo puts back those whose names are still free
// there (Restore). A command can hold a secret, so a part is never quoted: not in an error, a
// log or a reason, which name the action alone.

// actionPart is what an action's part holds.
type actionPart struct {
	Project string `json:"project"`
	Action  Action `json:"action"`
}

// ActionPartID is the id of the part of project.remove's undo that records the action id.
func ActionPartID(id string) string { return "action:" + id }

// ActionPart is the part of project.remove's undo that records a.
func ActionPart(a Action) undo.Part {
	data, _ := json.Marshal(actionPart{Project: a.ProjectID, Action: a}) // strings, numbers and times
	return undo.Part{ID: ActionPartID(a.ID), Data: data}
}

// ParseActionPart is the action that p records. Its error does not quote the part.
func ParseActionPart(p undo.Part) (Action, error) {
	var h actionPart
	if err := json.Unmarshal(p.Data, &h); err != nil || h.Action.ID == "" || h.Action.ProjectID == "" || h.Action.ProjectID != h.Project {
		return Action{}, fmt.Errorf("action: the part %s of a removal that this version cannot read", p.ID)
	}
	return h.Action, nil
}

// ProjectActions are the project's actions, in their order.
func (m *Manager) ProjectActions(projectID string) []Action {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.projectActions(projectID)
}

// Running is how many of the project's runs are running now: what forgetting it stops.
func (m *Manager) Running(projectID string) int {
	m.mu.Lock()
	defer m.mu.Unlock()
	n := 0
	for _, r := range m.runs {
		if r.run.ProjectID == projectID && r.run.State == RunRunning {
			n++
		}
	}
	return n
}

// ActionStands is how the action a that a removal forgot stands now: back (its id is there
// again), in the way of coming back (its project has an action of its name, made since), or as
// the removal left it.
func (m *Manager) ActionStands(a Action) (undo.Where, string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.actionStandsLocked(a)
}

func (m *Manager) actionStandsLocked(a Action) (undo.Where, string) {
	if _, ok := m.byID[a.ID]; ok {
		return undo.AsBefore, ""
	}
	for _, x := range m.projectActions(a.ProjectID) {
		if strings.EqualFold(x.Name, a.Name) {
			return undo.Moved, "an action named “" + x.Name + "” was made since"
		}
	}
	return undo.AsLeft, ""
}

// Restore puts back the action a that a removal forgot, with its id, after the project's
// actions, while it stands as the removal left it (ActionStands), checked under the lock that
// Create saves under; refused with undo.ErrMoved otherwise. Its project must be registered.
func (m *Manager) Restore(ctx context.Context, a Action) (Action, error) {
	if _, ok := m.opts.Projects.Snapshot().Project(a.ProjectID); !ok {
		return Action{}, fmt.Errorf("%w: action %q: its project did not come back", ErrNotFound, a.Name)
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	switch w, why := m.actionStandsLocked(a); w {
	case undo.AsBefore:
		return m.byID[a.ID], nil
	case undo.AsLeft:
	default:
		return Action{}, fmt.Errorf("%w: %w: action %q: %s", ErrFailedPrecondition, undo.ErrMoved, a.Name, why)
	}
	a.Position = len(m.projectActions(a.ProjectID))
	if err := insertAction(context.WithoutCancel(ctx), m.opts.DB, a); err != nil {
		return Action{}, err
	}
	m.byID[a.ID] = a
	m.rebuild(Updated{Action: a})
	m.log.Info("action restored", "action", a.ID, "project", a.ProjectID)
	return a, nil
}
