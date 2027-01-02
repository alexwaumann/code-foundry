package workspace

import (
	"cmp"
	"encoding/json"
	"fmt"
	"slices"

	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
)

// Change is one part of an edit, as its undo records it (internal/store/undo): what a field held
// before the edit, and what the edit left. A member's Before and After are In or Out.
type Change struct {
	Workspace string `json:"workspace"`
	Field     string `json:"field"`
	// Project is the member, for FieldMember.
	Project string `json:"project,omitempty"`
	Before  string `json:"before"`
	After   string `json:"after"`
}

// The fields of a Change, and a member's two states.
const (
	FieldMember  = "member"
	FieldPrimary = "primary"
	FieldName    = "name"
	FieldRoot    = "root"
	In           = "in"
	Out          = "out"
)

// Changes are the parts of the edit from before to after, in the order in which an undo puts
// them back: the members taken out come back first, so that a default that was one can come
// back too; then the default; then the members added go, when none is the default any more;
// then the name and the root. A part's id is its project's for a member, else its field's.
func Changes(before, after Workspace) []undo.Part {
	var back, primary, out, rest []Change
	for _, pid := range before.Members {
		if !after.Member(pid) {
			back = append(back, Change{Workspace: before.ID, Field: FieldMember, Project: pid, Before: In, After: Out})
		}
	}
	for _, pid := range after.Members {
		if !before.Member(pid) {
			out = append(out, Change{Workspace: before.ID, Field: FieldMember, Project: pid, Before: Out, After: In})
		}
	}
	if before.DefaultPrimary != after.DefaultPrimary {
		primary = append(primary, Change{Workspace: before.ID, Field: FieldPrimary, Before: before.DefaultPrimary, After: after.DefaultPrimary})
	}
	if before.Name != after.Name {
		rest = append(rest, Change{Workspace: before.ID, Field: FieldName, Before: before.Name, After: after.Name})
	}
	if before.RootPath != after.RootPath {
		rest = append(rest, Change{Workspace: before.ID, Field: FieldRoot, Before: before.RootPath, After: after.RootPath})
	}
	var parts []undo.Part
	for _, c := range slices.Concat(back, primary, out, rest) {
		data, _ := json.Marshal(c) // strings alone
		parts = append(parts, undo.Part{ID: cmp.Or(c.Project, c.Field), Data: data})
	}
	return parts
}

// ParseChange is the Change of an undo's part.
func ParseChange(p undo.Part) (Change, error) {
	var c Change
	if err := json.Unmarshal(p.Data, &c); err != nil {
		return Change{}, fmt.Errorf("workspace: the part %s of an undo: %w", p.ID, err)
	}
	return c, nil
}

// Stands is how the field of c stands now, beside the edit that it is a part of (StandsIn).
func (m *Manager) Stands(c Change) (undo.Where, string) {
	w, ok := m.Snapshot().Workspace(c.Workspace)
	return StandsIn(w, ok, c, m.opts.Projects.Snapshot())
}

// StandsIn is how the field of c stands in w (found: the workspace is there), beside the edit
// that c is a part of: as that edit left it, as it was before, changed since (with what it holds
// now), or gone with its workspace or, for a member taken out, with its project. projects names
// them; nil takes every project for registered, as the fake does.
func StandsIn(w Workspace, found bool, c Change, projects *project.Snapshot) (undo.Where, string) {
	if !found {
		return undo.Gone, "the workspace was removed since"
	}
	var now string
	switch c.Field {
	case FieldMember:
		now = Out
		if w.Member(c.Project) {
			now = In
		}
		if now == Out && c.After == Out && projects != nil {
			if _, ok := projects.Project(c.Project); !ok {
				return undo.Gone, "the project was removed from the app since"
			}
		}
	case FieldPrimary:
		now = w.DefaultPrimary
	case FieldName:
		now = w.Name
	case FieldRoot:
		now = w.RootPath
	default:
		return undo.Moved, "this version does not know the field " + c.Field
	}
	switch now {
	case c.After:
		return undo.AsLeft, ""
	case c.Before:
		return undo.AsBefore, ""
	}
	return undo.Moved, holds(c.Field, now, projects)
}

// holds says what field holds now, for an answer that leaves it as it is.
func holds(field, now string, projects *project.Snapshot) string {
	switch field {
	case FieldPrimary:
		if now == PrimaryWorkspace {
			return "new threads start in the workspace's folder since"
		}
		name := now
		if projects != nil {
			if r, ok := projects.Project(now); ok {
				name = r.Name
			}
		}
		return "new threads start in " + name + " since"
	case FieldName:
		return "it is called " + now + " since"
	case FieldRoot:
		return "its root is " + now + " since"
	}
	return "it changed since"
}
