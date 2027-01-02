package daemon

import (
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
)

// removalHolds is a project removal's holdSource (undo_holds.go): a removal that its caller can
// undo holds the worktrees the app made for the project (project.Registration.Worktrees) until
// the undo ends, so that Undo brings the project back with them. An archive's cleanup reaches a
// worktree of a project that is no longer registered by its path (archiveCleaner.
// cleanUnregistered), and keeps it for this hold. The undo's end cleans them up with a verdict of
// that moment (projectRemoval.Finish). A part holds while its project stands as the removal left
// it, as stands says without running git (project.Git.RegistrationStands).
func removalHolds(stands func(project.Registration) (undo.Where, string)) holdSource {
	return holdSource{What: removalWhat, Look: func() func(undo.Part) []string {
		return func(p undo.Part) []string {
			r, err := project.ParseRegistration(p)
			if err != nil || p.ID != project.RegistrationPartID(r.ID) || len(r.Worktrees) == 0 {
				return nil // another change's part, or an action's or a place's of this one
			}
			if w, _ := stands(r); w != undo.AsLeft {
				return nil
			}
			return r.Worktrees
		}
	}}
}

// removalWhat is what a project removal's undo takes back, as keptWhy says it.
const removalWhat = "the project's removal"

// ownRemoval is the part of a project removal's undo that holds the worktrees its registration
// part (id) records.
func ownRemoval(partID string) holdPart { return holdPart{What: removalWhat, ID: partID} }
