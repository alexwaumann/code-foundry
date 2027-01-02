package daemon

import (
	"context"
	"slices"
	"time"

	"github.com/alexwaumann/code-foundry/internal/store/undo"
)

// Worktrees that undos hold.
//
// A change whose undo needs a worktree back as the change left it holds the folder until the
// undo ends. An archive holds its thread's worktree, so that Undo brings the thread back with
// its folder and its ignored files (archive_holds.go). Every cleanup leaves a held worktree and
// says until when (keptWhy); the undo's Finish runs the change's own cleanup. The holds are
// read from the undos that may still be taken back (undo.Manager.Holding), by the undo's id:
// a restart keeps them, and the end of an undo lets them go. worktree.delete is the user's own
// decision and is not held.
//
// A kind of change holds worktrees with a holdSource (stores.go), and nothing else here
// changes for it.

// holdSource is one kind of change's holds. Look takes one look at the change's store and
// gives, for a part, the worktree paths it holds: none for another change's part, or for one
// that no longer stands as the change left it. What is what the undo takes back, for keptWhy:
// "the archive".
type holdSource struct {
	What string
	Look func() func(undo.Part) []string
}

// worktreeHold is a worktree that an undo holds until it runs out, and why. Part is the part
// that holds it.
type worktreeHold struct {
	Path, Why string
	Until     time.Time
	Part      holdPart
}

// holdPart names a part that holds worktrees: its source's What and its id.
type holdPart struct{ What, ID string }

// undoHolds are the worktrees that the undos hold, over its sources. A nil one holds none.
type undoHolds struct {
	undos   *undo.Manager
	sources []holdSource
}

// byUndo are the held worktrees by the id of the undo that holds them, said at now.
func (h *undoHolds) byUndo(now time.Time) map[string][]worktreeHold {
	if h == nil || h.undos == nil || len(h.sources) == 0 {
		return nil
	}
	list, err := h.undos.Holding(context.Background())
	if err != nil || len(list) == 0 {
		return nil
	}
	looks := make([]func(undo.Part) []string, len(h.sources))
	for i, s := range h.sources {
		looks[i] = s.Look()
	}
	out := map[string][]worktreeHold{}
	for _, u := range list {
		for _, p := range u.Parts {
			for i, look := range looks {
				for _, path := range look(p) {
					out[u.ID] = append(out[u.ID], worktreeHold{Path: path, Until: u.ExpiresAt, Why: keptWhy(u.ExpiresAt, now, h.sources[i].What),
						Part: holdPart{What: h.sources[i].What, ID: p.ID}})
				}
			}
		}
	}
	return out
}

// held are the held worktrees, one per path: the hold that lasts longest, but for the holds
// of the parts skip.
func (h *undoHolds) held(now time.Time, skip ...holdPart) []worktreeHold {
	var out []worktreeHold
	at := map[string]int{}
	for _, holds := range h.byUndo(now) {
		for _, w := range holds {
			i, seen := at[w.Path]
			switch {
			case slices.Contains(skip, w.Part):
			case !seen:
				at[w.Path] = len(out)
				out = append(out, w)
			case w.Until.After(out[i].Until):
				out[i] = w
			}
		}
	}
	return out
}

// look is one look at the holds: why the worktree at path is held, "" when it is not.
// worktree.list says it of a worktree that would go.
func (h *undoHolds) look() func(path string) string {
	held := h.held(time.Now())
	return func(path string) string {
		for _, w := range held {
			if inside(w.Path, path) {
				return w.Why
			}
		}
		return ""
	}
}

// why is why the worktree at path is held, "" when it is not: Clean Up says it.
func (h *undoHolds) why(path string) string { return h.look()(path) }

// holders are the held worktrees as the cleanup's holders (cleanup.go), each with why, but
// for the holds of the parts skip: a part that is being finished does not keep its own worktree.
func (h *undoHolds) holders(skip ...holdPart) []holder {
	var out []holder
	for _, w := range h.held(time.Now(), skip...) {
		out = append(out, holder{Cwd: w.Path, Why: w.Why})
	}
	return out
}

// keptWhy says why a cleanup keeps a worktree that an undo of what holds: "kept until 3:27
// PM, so the archive can be undone", with the date when it is not today's.
func keptWhy(until, now time.Time, what string) string {
	if until.IsZero() {
		return "kept while " + what + " can be undone"
	}
	until = until.In(now.Location())
	clock := until.Format("3:04 PM")
	if y, m, d := until.Date(); y != now.Year() || m != now.Month() || d != now.Day() {
		clock = until.Format("Jan 2 3:04 PM")
	}
	return "kept until " + clock + ", so " + what + " can be undone"
}
