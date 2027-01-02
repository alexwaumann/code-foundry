package daemon

import (
	"context"
	"log/slog"
	"path/filepath"

	"github.com/alexwaumann/code-foundry/internal/held"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
	"github.com/alexwaumann/code-foundry/internal/store/workspace"
)

// heldBy says, for each command whose undo holds a folder (internal/held), where a part of it
// holds one: what the start keeps of the held folders.
var heldBy = map[string]func(undo.Part) string{
	"workspace.remove": workspace.HeldBy,
	"project.delete":   project.HeldBy,
}

// sweepHeld moves on to the Trash each held folder that no live undo names, once the undos are
// settled: one that a crash between the steps of a change left, or one whose undo ended while
// its part stood changed (a part's Finish runs only while it stands as the change left it). Where
// the undos cannot be read, every folder stays.
func sweepHeld(ctx context.Context, log *slog.Logger, undos *undo.Manager, place held.Place) {
	list, err := undos.List(ctx, undo.User)
	if err != nil {
		log.Warn("held folders not swept: the undos could not be read", "err", err)
		return
	}
	keep := map[string]bool{}
	for _, u := range list {
		if name := heldBy[u.Command]; name != nil {
			for _, p := range u.Parts {
				if h := name(p); h != "" {
					keep[filepath.Clean(h)] = true
				}
			}
		}
	}
	place.Sweep(func(h string) bool { return keep[filepath.Clean(h)] })
}
