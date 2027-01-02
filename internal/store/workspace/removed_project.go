package workspace

import (
	"context"
	"fmt"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/store/undo"
)

// A removed project's place in the workspaces. project.remove drops the project from every
// workspace (ProjectRemoved), and its undo records, for each, the member taken out and the
// default that moved with it: the Changes of that drop, as workspace.edit's undo has them, so
// that the same check puts them back (RestoreMembership, by project.restore once the project is
// registered again). Their ids name the workspace, since one removal touches several.

// MembershipParts are the parts of project.remove's undo for pid's place in the workspaces it is
// a member of, as ProjectRemoved is about to drop it.
func (m *Manager) MembershipParts(pid string) []undo.Part {
	var parts []undo.Part
	for _, w := range m.Snapshot().Workspaces {
		if !w.Member(pid) {
			continue
		}
		after := w
		after.Members = append([]string(nil), w.Members...)
		DropMember(&after, pid)
		for _, p := range Changes(w, after) {
			c, err := ParseChange(p)
			if err != nil {
				continue
			}
			p.ID = c.Field + ":" + w.ID
			parts = append(parts, p)
		}
	}
	return parts
}

// RemovedProject is the project of the part c of a removed project's place: the member taken
// out, or the default that moved with it (which was that project).
func (c Change) RemovedProject() string {
	if c.Field == FieldPrimary {
		return c.Before
	}
	return c.Project
}

// IsMembershipPart reports whether p is one of MembershipParts.
func IsMembershipPart(p undo.Part) bool {
	return strings.HasPrefix(p.ID, FieldMember+":") || strings.HasPrefix(p.ID, FieldPrimary+":")
}

// MembershipStands is how the part c of a removed project's place stands now. The project
// itself may not be registered yet: it comes back before its places (project.remove's undo),
// and is not in the way of them until then.
func (m *Manager) MembershipStands(c Change) (undo.Where, string) {
	w, ok := m.Snapshot().Workspace(c.Workspace)
	return StandsIn(w, ok, c, nil)
}

// RestoreMembership puts back the part c of a removed project's place (MembershipParts): the
// project as a member again, or the default that moved with it. It is workspace.edit's way
// back, with the same check (Edit.Undoing): done only while the workspace stands as the removal
// left it, and refused with undo.ErrMoved otherwise. project.restore calls it once the project
// is registered again.
func (m *Manager) RestoreMembership(ctx context.Context, c Change) (Workspace, error) {
	e := Edit{Undoing: &c}
	switch c.Field {
	case FieldMember:
		e.Add = []string{c.Project}
	case FieldPrimary:
		e.DefaultPrimary = c.Before
	default:
		return Workspace{}, fmt.Errorf("%w: the field %s is not a project's place", ErrInvalidArgument, c.Field)
	}
	return m.Edit(ctx, c.Workspace, e)
}
