package thread

import (
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strconv"

	"github.com/alexwaumann/code-foundry/internal/model"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
	"github.com/alexwaumann/code-foundry/internal/store/workspace"
)

// The undo of a change of a thread's settings (thread.rename, thread.edit, thread.project.add
// and thread.project.remove): the store records what each of the fields that the user edits
// held before and after the change, in the transaction that saves the row (changeLocked), and
// a way back, which carries its part in the context (Undoing), puts a field back only while it
// still holds what the change left there, under the store's lock.

// Change is one part of a change of a thread's settings, as its undo records it: what a field
// held before the change, and what the change left. A label's and a project's Before and After
// are In or Out.
type Change struct {
	Thread string `json:"thread"`
	Field  string `json:"field"`
	// Key is the label, or the project's id, for FieldLabel and FieldProject.
	Key    string `json:"key,omitempty"`
	Before string `json:"before"`
	After  string `json:"after"`
	// Naming is how the name before a rename was given, for FieldName: NamedAuto, NamedProvisional,
	// or "" by the user. The way back gives it back with the name, so that a name the namer gave
	// is the namer's again.
	Naming string `json:"naming,omitempty"`
	// Links are the branch links that taking the project out dropped (dropBranchLinks), for
	// FieldProject: its way back links them again.
	Links []LinkedPullRequest `json:"links,omitempty"`
}

// The fields of a Change, a label's and a project's two states, and how a name was given.
const (
	FieldName        = "name"
	FieldModel       = "model"
	FieldEffort      = "effort"
	FieldPermission  = "permission"
	FieldBudget      = "budget"
	FieldLabel       = "label"
	FieldProject     = "project"
	FieldWorkspace   = "workspace"
	In               = "in"
	Out              = "out"
	NamedAuto        = "auto"
	NamedProvisional = "provisional"
)

// Changes are the parts of the change from before to after, in the order in which an undo puts
// them back: the settings, then the labels and the projects, the ones taken out first, then the
// workspace last, as taking a project out or adding one leaves the workspace and following it
// again needs the set it had. A part's id is its field's, a label's "label:<label>" and a
// project's its id.
func Changes(before, after Thread) []undo.Part {
	var cs []Change
	add := func(field, b, a string) {
		if b != a {
			cs = append(cs, Change{Thread: before.ID, Field: field, Before: b, After: a})
		}
	}
	if before.Name != after.Name {
		cs = append(cs, Change{Thread: before.ID, Field: FieldName, Before: before.Name, After: after.Name, Naming: naming(before)})
	}
	add(FieldModel, before.Model, after.Model)
	add(FieldEffort, before.Effort, after.Effort)
	add(FieldPermission, permissionWord(before.PermissionMode), permissionWord(after.PermissionMode))
	add(FieldBudget, budgetText(before.BudgetUSD), budgetText(after.BudgetUSD))
	cs = append(cs, setChanges(before.ID, FieldLabel, before.Labels, after.Labels)...)
	projects := setChanges(before.ID, FieldProject, before.Projects(), after.Projects())
	if len(projects) > 0 {
		// The branch links that went with a project taken out come back with it.
		dropped := slices.DeleteFunc(slices.Clone(before.LinkedPullRequests), func(l LinkedPullRequest) bool {
			return slices.ContainsFunc(after.LinkedPullRequests, func(k LinkedPullRequest) bool { return k.URL == l.URL })
		})
		for i := range projects {
			if projects[i].Before == In && len(dropped) > 0 {
				projects[i].Links, dropped = dropped, nil
			}
		}
	}
	cs = append(cs, projects...)
	add(FieldWorkspace, before.WorkspaceID, after.WorkspaceID)
	parts := make([]undo.Part, 0, len(cs))
	for _, c := range cs {
		data, _ := json.Marshal(c) // strings and links alone
		parts = append(parts, undo.Part{ID: c.partID(), Data: data})
	}
	return parts
}

// setChanges are the parts of a set from before to after: the members taken out, then the ones added.
func setChanges(thread, field string, before, after []string) []Change {
	var out, in []Change
	for _, k := range before {
		if !slices.Contains(after, k) {
			out = append(out, Change{Thread: thread, Field: field, Key: k, Before: In, After: Out})
		}
	}
	for _, k := range after {
		if !slices.Contains(before, k) {
			in = append(in, Change{Thread: thread, Field: field, Key: k, Before: Out, After: In})
		}
	}
	return append(out, in...)
}

func (c Change) partID() string {
	switch c.Field {
	case FieldLabel:
		return "label:" + c.Key
	case FieldProject:
		return c.Key
	}
	return c.Field
}

// naming is how s's name was given (Change.Naming).
func naming(s Thread) string {
	switch {
	case s.NameProvisional:
		return NamedProvisional
	case s.AutoNamed:
		return NamedAuto
	}
	return ""
}

// permissionWord is p as thread.edit --permission names it.
func permissionWord(p PermissionMode) string {
	switch p.orAuto() {
	case PermissionSupervised:
		return "supervised"
	case PermissionAcceptEdits:
		return "accept-edits"
	}
	return "auto"
}

// budgetText is a budget as thread.edit --budget takes it: "0" for none.
func budgetText(usd float64) string { return strconv.FormatFloat(usd, 'f', -1, 64) }

// ParseChange is the Change of an undo's part.
func ParseChange(p undo.Part) (Change, error) {
	var c Change
	if err := json.Unmarshal(p.Data, &c); err != nil {
		return Change{}, fmt.Errorf("thread: the part %s of an undo: %w", p.ID, err)
	}
	return c, nil
}

// StandsIn is how the field of c stands in s (found: the thread is there), beside the change
// that c is a part of: as that change left it, as it was before, changed since (with what it
// holds now), or gone with its thread. workspaceName names a workspace for the answer; nil
// names it by its id.
func StandsIn(s Thread, found bool, c Change, workspaceName func(string) string) (undo.Where, string) {
	if !found {
		return undo.Gone, "the thread was removed since"
	}
	var now string
	switch c.Field {
	case FieldName:
		now = s.Name
	case FieldModel:
		now = s.Model
	case FieldEffort:
		now = s.Effort
	case FieldPermission:
		now = permissionWord(s.PermissionMode)
	case FieldBudget:
		now = budgetText(s.BudgetUSD)
	case FieldLabel:
		now = Out
		if slices.Contains(s.Labels, c.Key) {
			now = In
		}
	case FieldProject:
		now = Out
		if slices.Contains(s.Projects(), c.Key) {
			now = In
		}
	case FieldWorkspace:
		now = s.WorkspaceID
	default:
		return undo.Moved, "this version does not know the field " + c.Field
	}
	switch now {
	case c.After:
		return undo.AsLeft, ""
	case c.Before:
		return undo.AsBefore, ""
	}
	return undo.Moved, holds(c.Field, now, workspaceName)
}

// holds says what field holds now, for an answer that leaves it as it is.
func holds(field, now string, workspaceName func(string) string) string {
	switch field {
	case FieldName:
		return "it is called " + now + " since"
	case FieldModel:
		return "it uses " + model.Label(now) + " since"
	case FieldEffort:
		return "its reasoning is " + now + " since"
	case FieldPermission:
		return "it runs " + now + " since"
	case FieldBudget:
		if now == "0" {
			return "it has no budget since"
		}
		return "its budget is $" + now + " since"
	case FieldWorkspace:
		if now == "" {
			return "it follows no workspace since"
		}
		if workspaceName != nil {
			now = workspaceName(now)
		}
		return "it follows workspace " + now + " since"
	}
	return "it changed since"
}

// Stands is how the field of c stands now, beside the change that it is a part of (StandsIn).
func (m *Manager) Stands(c Change) (undo.Where, string) {
	m.mu.Lock()
	rec, ok := m.recs[c.Thread]
	var s Thread
	if ok {
		s = rec.s
	}
	m.mu.Unlock()
	return StandsIn(s, ok, c, m.workspaceName)
}

// WorkspaceName is the name of workspace ref (an id or a name), for an undo's label; ref when
// it is not known.
func (m *Manager) WorkspaceName(ref string) string {
	if m.opts.Workspaces == nil {
		return ref
	}
	if w, err := workspace.ResolveWorkspace(m.opts.Workspaces.Snapshot(), ref); err == nil {
		return cmp.Or(w.Name, ref)
	}
	return ref
}

type undoingKey struct{}

// Undoing is ctx for a call that puts back the part c of an undo: the store changes the thread
// only while it still stands as c's change left it, under its lock, and refuses with
// undo.ErrMoved otherwise.
func Undoing(ctx context.Context, c Change) context.Context {
	return context.WithValue(ctx, undoingKey{}, c)
}

// UndoingIn is the part that ctx's call puts back (Undoing), for thread id.
func UndoingIn(ctx context.Context, id string) (Change, bool) {
	c, ok := ctx.Value(undoingKey{}).(Change)
	return c, ok && c.Thread == id
}

// refuseMoved refuses ctx's way back for s when s no longer stands as the change it takes back
// left it: call it under the lock that the change is saved under.
func (m *Manager) refuseMoved(ctx context.Context, s Thread) error {
	c, ok := UndoingIn(ctx, s.ID)
	if !ok {
		return nil
	}
	if w, why := StandsIn(s, true, c, m.workspaceName); w != undo.AsLeft {
		return fmt.Errorf("%w: %s", undo.ErrMoved, cmp.Or(why, "it is as it was before already"))
	}
	return nil
}

// refuseMovedNow is refuseMoved for thread id as it is now, for a change whose write waits for
// Claude (setLive): the lock is not held across the request.
func (m *Manager) refuseMovedNow(ctx context.Context, id string) error {
	if _, ok := UndoingIn(ctx, id); !ok {
		return nil
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	rec, err := m.record(id)
	if err != nil {
		return err
	}
	return m.refuseMoved(ctx, rec.s)
}

// changeLocked applies fn to rec for ctx's call: a way back is refused unless the thread stands
// as its change left it (refuseMoved), and what fn changed of the fields that the user edits
// goes in the call's undo (Changes), in the transaction that saves the row. m.mu is held.
func (m *Manager) changeLocked(ctx context.Context, rec *record, fn func(*record)) error {
	if err := m.refuseMoved(ctx, rec.s); err != nil {
		return err
	}
	before := rec.s
	fn(rec)
	m.commitPartsLocked(ctx, rec, true, Changes(before, rec.s))
	return nil
}

// updateFor is update for ctx's call: what fn changed of the fields that the user edits goes in
// its undo, when the change is saved (persist).
func (m *Manager) updateFor(ctx context.Context, id string, persist bool, fn func(*record)) (Thread, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	rec, ok := m.recs[id]
	if !ok {
		return Thread{}, false
	}
	before := rec.s
	fn(rec)
	var parts []undo.Part
	if persist {
		parts = Changes(before, rec.s)
	}
	m.commitPartsLocked(ctx, rec, persist, parts)
	return rec.s, true
}

// saveRow writes s, and the parts of ctx's call's undo in the same transaction: the row is
// saved even when the undo cannot be, which then the call goes on without. recorded says
// whether the parts went in the undo.
func (m *Manager) saveRow(ctx context.Context, s Thread, parts []undo.Part) (recorded bool, _ error) {
	ctx = context.WithoutCancel(ctx)
	if len(parts) == 0 || undo.From(ctx) == nil {
		return false, saveThread(ctx, m.opts.DB, s)
	}
	tx, err := m.opts.DB.BeginTx(ctx, nil)
	if err != nil {
		return false, fmt.Errorf("thread: save %s: %w", s.ID, err)
	}
	err = saveThread(ctx, tx, s)
	if err == nil {
		if rerr := undo.Record(ctx, tx, parts...); rerr != nil {
			_ = tx.Rollback()
			m.log.Error("record the undo of a thread's change", "thread", s.ID, "err", rerr)
			return false, saveThread(ctx, m.opts.DB, s)
		}
		err = tx.Commit()
	}
	if err != nil {
		_ = tx.Rollback()
		return false, fmt.Errorf("thread: save %s: %w", s.ID, err)
	}
	return true, nil
}
