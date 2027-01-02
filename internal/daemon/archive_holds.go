package daemon

import (
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
)

// archiveHolds is the archive's holdSource (undo_holds.go): an archive that its caller can
// undo holds its thread's worktrees until the undo ends (thread.Archived.HoldsWorktree), so
// that Undo brings the thread back with its folder and its ignored files; so does another
// archived thread that shares one. The undo's end runs the archive's own cleanup
// (thread.Manager.FinishArchived). A part holds while its thread stands as the archive left it.
func archiveHolds(threads func() *thread.Snapshot, checkouts func(thread.Thread) []thread.Checkout) holdSource {
	return holdSource{What: archiveWhat, Look: func() func(undo.Part) []string {
		snap := threads()
		return func(p undo.Part) []string {
			a, err := thread.ParseArchived(p)
			if err != nil || !a.HoldsWorktree || snap == nil {
				return nil // another change's part
			}
			t, ok := snap.Thread(a.Thread)
			if w, _ := thread.StandsArchived(t, ok, a); w != undo.AsLeft {
				return nil
			}
			var out []string
			for _, co := range checkouts(t) {
				if archiveCleans(t, co) { // what the cleanup after the archive would take
					out = append(out, co.Path)
				}
			}
			return out
		}
	}}
}

// archiveWhat is what an archive's undo takes back, as keptWhy says it.
const archiveWhat = "the archive"

// ownArchive is the part of an archive's undo that holds thread id's worktrees.
func ownArchive(id string) holdPart { return holdPart{What: archiveWhat, ID: id} }
