package daemon

import (
	"context"
	"errors"
	"fmt"
	"os"

	"github.com/alexwaumann/code-foundry/internal/store/newproject"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
)

// A project's delete with its undo (project.delete): a removal (project_removal.go) that also
// takes the folder, which New Project made in the projects directory. The folder waits in the
// app's place for held folders (internal/held) while the undo lasts, rather than going to the
// Trash at once: the undo renames it back, then puts the rest back by the removal's parts, and
// the undo's end moves it on to the Trash. Where the folder cannot be kept there (another
// volume, no permission), it goes to the Trash at once as it always did, and the delete has no
// undo, which its answer says.
//
// What a removal holds back for its undo, the delete leaves as it always did: the worktrees made
// for the project stay where they are, so its record names none.
//
// A crash between the folder's move and the record of where it is held leaves a record without
// Held: the next start moves the folder on to the Trash, as no undo names it (sweepHeld), which is
// where a delete always put it.

// removalDeletes is the new-project store as a delete uses it.
type removalDeletes interface {
	Deleting(ctx context.Context, id string, opts newproject.DeleteOptions) (project.Project, func(), error)
}

// Delete implements api.Removal. untouched deletes only while the folder holds nothing but what
// New Project made; it is the Add Project dialog's cleanup of a project it made, and records no
// undo.
func (r *projectRemoval) Delete(ctx context.Context, id string, untouched bool) error {
	p, release, err := r.deletes.Deleting(ctx, id, newproject.DeleteOptions{Untouched: untouched})
	if err != nil {
		return err
	}
	defer release()
	var parts []undo.Part
	if !untouched {
		parts = r.deleteParts(p)
	}
	if err := undo.RecordPending(ctx, parts...); err != nil {
		return err
	}
	held := ""
	if undo.Holds(ctx) {
		if held, err = r.held.Take(p.Path); err != nil {
			r.log.Warn("delete: the folder could not be kept for the undo, so it goes to the Trash", "project", p.ID, "err", err)
			undo.Happened(ctx) // none: this delete has no undo
			undo.From(ctx).Warn("this cannot be undone: the app could not keep its folder for the undo, so it went to the Trash")
		}
	}
	trashed := ""
	if held == "" {
		if trashed, err = r.held.Trash(p.Path); err != nil {
			undo.Happened(ctx)
			r.log.Warn("delete: the Trash refused the folder", "project", p.ID, "err", err)
			return fmt.Errorf("%w: the folder of %s could not go to the Trash, so nothing was deleted: %w", newproject.ErrFailed, p.Name, err)
		}
	}
	// Only where it was read and its folder moved from: a locate that finished since would leave
	// the undo, and the folder, at the place the project left. Refused, the folder goes back.
	if err := r.projects.UnregisterAt(ctx, p.ID, p.Path); err != nil {
		undo.Happened(ctx)
		return fmt.Errorf("unregister %s: %w; %s", p.Name, err, r.folderBack(p, held, trashed))
	}
	r.actions.ProjectRemoved(ctx, p.ID)
	if err := r.workspaces.ProjectRemoved(ctx, p.ID); err != nil && !errors.Is(err, context.Canceled) {
		r.log.Warn("drop a deleted project from workspaces", "project", p.ID, "err", err)
	}
	if held != "" {
		parts[0] = heldAt(parts[0], held)
		r.log.Info("project deleted: its folder is kept until its undo ends", "project", p.ID, "held", held)
	} else {
		r.log.Info("project deleted: its folder is in the Trash", "project", p.ID, "trash", trashed)
	}
	undo.Happened(ctx, parts...)
	return nil
}

// deleteParts are the undo's parts of deleting p, read before anything goes: a removal's, the
// registration first, without its worktrees, which a delete leaves where they are.
func (r *projectRemoval) deleteParts(p project.Project) []undo.Part {
	parts := r.parts(p)
	parts[0] = withRegistration(parts[0], func(g *project.Registration) { g.Worktrees = nil })
	return parts
}

// heldAt is the registration part p with where the delete holds the project's folder.
func heldAt(p undo.Part, held string) undo.Part {
	return withRegistration(p, func(g *project.Registration) { g.Held = held })
}

// withRegistration is the registration part p as edit changes it.
func withRegistration(p undo.Part, edit func(*project.Registration)) undo.Part {
	g, err := project.ParseRegistration(p)
	if err != nil {
		return p // cannot happen: parts made it
	}
	edit(&g)
	return g.Part()
}

// folderBack puts p's folder back from where the delete moved it (held, else trashed) once the
// delete cannot go on, and says where it is.
func (r *projectRemoval) folderBack(p project.Project, held, trashed string) string {
	if held != "" {
		if err := r.held.Back(held, p.Path); err != nil {
			r.log.Warn("delete: the folder stays where the app kept it", "project", p.ID, "held", held, "err", err)
			return "its folder is at " + held
		}
		r.held.Release(held) // the folder that held it, now empty
		return "its folder is back"
	}
	if err := os.Rename(trashed, p.Path); err != nil {
		r.log.Warn("delete: the folder stays in the Trash", "project", p.ID, "trash", trashed, "err", err)
		return "its folder is in the Trash at " + trashed
	}
	return "its folder is back"
}

// deletedStands is how the project of g, which a delete took with its folder (g.Held), stands:
// as the delete left it while the app holds its folder and nothing is at its place; back once
// registered there again; in the way where something is at its place, or the folder is no
// longer where the app kept it. A folder back at its place and not registered (a crash during
// the undo) stands as a removed project's does.
func (r *projectRemoval) deletedStands(ctx context.Context, g project.Registration) (undo.Where, string) {
	_, err := os.Lstat(g.Path)
	empty := errors.Is(err, os.ErrNotExist)
	switch {
	case r.held.Holds(g.Held) && !empty:
		return undo.Moved, "something is in its folder's place, " + g.Path
	case r.held.Holds(g.Held):
		return r.projects.RegistrationStands(g)
	case empty:
		if w, why := r.projects.RegistrationStands(g); w != undo.AsLeft {
			return w, why
		}
		return undo.Moved, "its folder is no longer where the app kept it"
	}
	return r.projects.RegistrationChecked(ctx, g)
}

// restoreDeleted puts back the project of g and its folder: the folder first, from where the app
// keeps it, then the registration, as a removal's; where that is refused, the folder goes back
// to where it was kept, for another try.
func (r *projectRemoval) restoreDeleted(ctx context.Context, g project.Registration) error {
	switch w, why := r.deletedStands(ctx, g); w {
	case undo.AsLeft, undo.AsBefore:
	default:
		return fmt.Errorf("%w: %w: project %s: %s", project.ErrFailedPrecondition, undo.ErrMoved, g.Name, why)
	}
	back := false
	if r.held.Holds(g.Held) {
		if err := r.held.Back(g.Held, g.Path); err != nil {
			return fmt.Errorf("project %s: its folder could not come back: %w", g.Name, err)
		}
		back = true
	}
	if _, err := r.projects.Restore(ctx, g); err != nil {
		if back {
			if backErr := os.Rename(g.Path, g.Held); backErr != nil {
				r.log.Warn("deleted project not restored: its folder stays at its place", "project", g.ID, "path", g.Path, "err", backErr)
			}
		}
		return err
	}
	r.held.Release(g.Held) // the folder that held it, now empty
	return nil
}
