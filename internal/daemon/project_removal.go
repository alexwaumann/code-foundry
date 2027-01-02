package daemon

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/held"
	refusal "github.com/alexwaumann/code-foundry/internal/refuse" // auth.go has a refuse of its own
	"github.com/alexwaumann/code-foundry/internal/store/action"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/internal/store/terminal"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
	"github.com/alexwaumann/code-foundry/internal/store/workspace"
	"github.com/alexwaumann/code-foundry/internal/termlabel"
)

// A project's removal with its undo (api.Project.WithRemoval). The removal forgets the project
// as it always did: the registration, its actions (stopping their runs) and its places in the
// workspaces. What it took goes into the undo's own parts, in the order the undo puts them back:
// the registration first, so that the actions and the places find their project. The worktrees
// the app made for it are held back while the undo lasts, rather than cleaned up at once, and
// the undo's end cleans them up with a verdict of that moment (Finish). Every cleanup and delete
// of a worktree goes through its registered project, which a removed one is not, but for an
// archive's, which reaches one by its path: the undo holds them from it (removal_holds.go).
//
// What runs is not recorded and does not come back: the removal stops the project's action runs,
// and the shell reaper closes its terminals once the project goes. The plan counts them, which
// keeps the question (UndoPlan.Loses).
//
// An action's part holds its command, which may hold a secret: a part is never quoted, in an
// error, a log or a reason. The undo's label and states are all that the list shows.

// removalProjects is the project store as a removal uses it.
type removalProjects interface {
	Snapshot() *project.Snapshot
	UnregisterAt(ctx context.Context, id, path string) error
	RepositoryOf(id string) (project.Repository, bool)
	RegistrationStands(r project.Registration) (undo.Where, string)
	RegistrationChecked(ctx context.Context, r project.Registration) (undo.Where, string)
	Restore(ctx context.Context, r project.Registration) (project.Project, error)
	FinishRemoved(ctx context.Context, r project.Registration, hold func(path string) string, removing func(context.Context, project.Worktree)) []project.RemovedWorktree
}

// removalActions is the action store as a removal uses it.
type removalActions interface {
	Snapshot() *action.Snapshot
	ProjectActions(projectID string) []action.Action
	Running(projectID string) int
	ProjectRemoved(ctx context.Context, projectID string)
	ActionStands(a action.Action) (undo.Where, string)
	Restore(ctx context.Context, a action.Action) (action.Action, error)
}

// removalWorkspaces is the workspace store as a removal uses it.
type removalWorkspaces interface {
	Snapshot() *workspace.Snapshot
	MembershipParts(projectID string) []undo.Part
	MembershipStands(c workspace.Change) (undo.Where, string)
	RestoreMembership(ctx context.Context, c workspace.Change) (workspace.Workspace, error)
	ProjectRemoved(ctx context.Context, projectID string) error
}

type projectRemoval struct {
	log        *slog.Logger
	projects   removalProjects
	actions    removalActions
	workspaces removalWorkspaces
	// cleanNow cleans up the project's worktrees at once, as a removal without an undo does
	// (archiveCleaner.unregistering).
	cleanNow func(ctx context.Context, projectID string)
	// holders keep worktrees from the cleanup at the undo's end: the threads that are not
	// archived, and the undos that hold worktrees, but for the holds of the parts skip
	// (archiveCleaner.holders).
	holders func(skip ...holdPart) []holder
	// removing hears of each worktree right before the undo's end removes it (beforeRemoval).
	removing func(context.Context, project.Worktree)
	// terminals are the terminals now; nil for none.
	terminals func() []terminal.Terminal
	// deletes checks a project's delete (project_delete.go), and held keeps its folder until the
	// undo ends; its Trash takes the folder of a delete with no undo.
	deletes removalDeletes
	held    held.Place
}

// errTooLarge is a plan whose parts are over what an undo may hold: the call asks, and goes on
// without an undo, as any change too large to record does.
var errTooLarge = fmt.Errorf("too large to record: over %d KiB", undo.MaxParts>>10)

// parts are what removing the project id takes, as the undo's parts.
func (r *projectRemoval) parts(p project.Project) []undo.Part {
	repo, _ := r.projects.RepositoryOf(p.ID)
	parts := []undo.Part{project.RegistrationOf(p, repo).Part()}
	for _, a := range r.actions.ProjectActions(p.ID) {
		parts = append(parts, action.ActionPart(a))
	}
	return append(parts, r.workspaces.MembershipParts(p.ID)...)
}

// Plan implements api.Removal.
func (r *projectRemoval) Plan(_ context.Context, id string) (command.ProjectRemoval, error) {
	p, ok := r.projects.Snapshot().Project(id)
	if !ok {
		return command.ProjectRemoval{}, fmt.Errorf("%w: no project %s", project.ErrNotFound, id)
	}
	if raw, err := json.Marshal(r.parts(p)); err != nil || len(raw) > undo.MaxParts {
		return command.ProjectRemoval{}, errTooLarge
	}
	return command.ProjectRemoval{Name: p.Name, Running: r.actions.Running(id), Terminals: r.openTerminals(id)}, nil
}

// openTerminals is how many terminals of the project id run: what the shell reaper closes once
// the project goes (its shells and action terminals, not a free one).
func (r *projectRemoval) openTerminals(id string) int {
	if r.terminals == nil {
		return 0
	}
	n := 0
	for _, t := range r.terminals() {
		if t.State != terminal.StateExited && termlabel.IsPanel(t.Labels) && !termlabel.IsFree(t.Labels) && t.Labels[termlabel.Project] == id {
			n++
		}
	}
	return n
}

// Remove implements api.Removal.
func (r *projectRemoval) Remove(ctx context.Context, id string) error {
	p, ok := r.projects.Snapshot().Project(id)
	if !ok {
		return fmt.Errorf("%w: no project %s", project.ErrNotFound, id)
	}
	// Nothing asked because nothing ran when the plan looked: a run or a terminal started since
	// is not stopped unasked.
	if undo.From(ctx).Vouched() && r.actions.Running(id)+r.openTerminals(id) > 0 {
		return refusal.Changed("%w: an action or a terminal of project %s started since, which removing it would stop: remove it again to be asked",
			project.ErrFailedPrecondition, p.Name)
	}
	parts := r.parts(p)
	if err := undo.RecordPending(ctx, parts...); err != nil {
		return err
	}
	if !undo.Holds(ctx) {
		// No undo: the worktrees go now, as they always did.
		r.cleanNow(ctx, id)
	}
	// Only where it was when its parts were read: a locate that finished since would leave the
	// undo at the folder the project left.
	if err := r.projects.UnregisterAt(ctx, id, p.Path); err != nil {
		undo.Happened(ctx)
		return err
	}
	r.actions.ProjectRemoved(ctx, id)
	if err := r.workspaces.ProjectRemoved(ctx, id); err != nil && !errors.Is(err, context.Canceled) {
		r.log.Warn("drop a removed project from workspaces", "project", id, "err", err)
	}
	undo.Happened(ctx, parts...)
	return nil
}

// Stands implements api.Removal.
func (r *projectRemoval) Stands(ctx context.Context, part undo.Part) (undo.Where, string) {
	switch {
	case strings.HasPrefix(part.ID, "project:"):
		g, err := project.ParseRegistration(part)
		if err != nil {
			return undo.Gone, err.Error()
		}
		if g.Held != "" {
			return r.deletedStands(ctx, g)
		}
		return r.projects.RegistrationChecked(ctx, g)
	case strings.HasPrefix(part.ID, "action:"):
		a, err := action.ParseActionPart(part)
		if err != nil {
			return undo.Gone, err.Error()
		}
		if r.unregistered(a.ProjectID) {
			if _, ok := r.actions.Snapshot().Action(a.ID); ok {
				return undo.AsLeft, "" // its project went; a crash came before the action went with it
			}
		}
		return r.actions.ActionStands(a)
	case workspace.IsMembershipPart(part):
		c, err := workspace.ParseChange(part)
		if err != nil {
			return undo.Gone, err.Error()
		}
		if pid := c.RemovedProject(); r.unregistered(pid) {
			w, ok := r.workspaces.Snapshot().Workspace(c.Workspace)
			if ok && (c.Field == workspace.FieldMember && w.Member(pid) || c.Field == workspace.FieldPrimary && w.DefaultPrimary == pid) {
				return undo.AsLeft, "" // the same, for its place in a workspace
			}
		}
		return r.workspaces.MembershipStands(c)
	}
	return undo.Gone, "the part " + part.ID + " is not one of a project's removal"
}

// unregistered reports whether the project id is not registered: a thing of its still there is
// one that its removal was about to take.
func (r *projectRemoval) unregistered(id string) bool {
	_, ok := r.projects.Snapshot().Project(id)
	return !ok
}

// Restore implements api.Removal.
func (r *projectRemoval) Restore(ctx context.Context, part undo.Part) error {
	switch {
	case strings.HasPrefix(part.ID, "project:"):
		g, err := project.ParseRegistration(part)
		if err != nil {
			return err
		}
		if g.Held != "" {
			return r.restoreDeleted(ctx, g)
		}
		_, err = r.projects.Restore(ctx, g)
		return err
	case strings.HasPrefix(part.ID, "action:"):
		a, err := action.ParseActionPart(part)
		if err != nil {
			return err
		}
		if r.unregistered(a.ProjectID) {
			return notBack(a.ProjectID)
		}
		_, err = r.actions.Restore(ctx, a)
		return err
	case workspace.IsMembershipPart(part):
		c, err := workspace.ParseChange(part)
		if err != nil {
			return err
		}
		if pid := c.RemovedProject(); r.unregistered(pid) {
			return notBack(pid)
		}
		_, err = r.workspaces.RestoreMembership(ctx, c)
		return err
	}
	return fmt.Errorf("%w: the part %s is not put back by project.restore", project.ErrInvalidArgument, part.ID)
}

// notBack is the refusal of an action's or a place's part while its project, id, is not
// registered: the project's own part comes back first, and may have been refused as something
// that may pass (its folder is not there now). Kept for the same try, so that the project comes
// back with them rather than without.
func notBack(id string) error {
	return refusal.Passing("%w: its project %s is not back yet", project.ErrFailedPrecondition, id)
}

// Finish implements api.Removal.
func (r *projectRemoval) Finish(ctx context.Context, part undo.Part) {
	if !strings.HasPrefix(part.ID, "project:") {
		return // an action and a place were deleted with the removal: nothing was held
	}
	g, err := project.ParseRegistration(part)
	if err != nil {
		r.log.Warn("finish a project's removal", "part", part.ID, "err", err)
		return
	}
	if g.Held != "" {
		r.held.Release(g.Held) // a delete's folder goes on to the Trash; it held no worktrees
		return
	}
	// This part's own hold (removalHolds) does not keep the worktrees from it: an undo that
	// undo.run took finishes the parts it dropped while it still runs, and so still holds.
	hold := func(path string) string {
		var held []holder
		var terms []terminal.Terminal
		if r.holders != nil {
			held = r.holders(ownRemoval(part.ID))
		}
		if r.terminals != nil {
			terms = r.terminals()
		}
		return cleanupHold(path, held, terms)
	}
	for _, w := range r.projects.FinishRemoved(ctx, g, hold, r.removing) {
		if !w.Removed {
			r.log.Info("worktree of a removed project kept", "project", g.ID, "path", w.Path, "reason", w.Reason)
		}
	}
}
