package daemon

import (
	"context"
	"errors"
	"log/slog"
	"sync"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/store/settings"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
	"github.com/alexwaumann/code-foundry/internal/store/usertheme"
)

// undoneMarker marks the thread item that carries an undo as undone (*thread.Manager).
type undoneMarker interface {
	MarkUndone(ctx context.Context, id, undoID string) error
}

// startUndoFollow keeps what shows an undo beside its change, as a theme card in a thread does,
// in step with it: the item that carries an undo says undone once it was used with everything
// back, whoever used it, before undo.run answers (undo.Manager.OnUndone); and an undo without an
// expiry is looked at again after a change to what such undos take (the themes, the settings'
// slots), so that the window's list says where it stands now (undo.Manager.Recheck). Start it
// before Settle, which may find a run that a crash cut done. The returned func stops it.
func startUndoFollow(ctx context.Context, log *slog.Logger, b *bus.Bus, undos *undo.Manager, items undoneMarker) func() {
	undos.OnUndone(func(ctx context.Context, u undo.Undo) {
		t, ok := undo.ThreadOf(u.Principal)
		if !ok {
			return
		}
		// Most undos have no item that carries them.
		if err := items.MarkUndone(ctx, t, u.ID); err != nil && !errors.Is(err, thread.ErrNotFound) {
			log.Warn("undo: the item that carries it not marked undone", "undo", u.ID, "thread", t, "err", err)
		}
	})
	ctx, cancel := context.WithCancel(ctx)
	themes := bus.Subscribe[usertheme.Changed](b, 16)
	set := bus.Subscribe[settings.Changed](b, 16)
	var wg sync.WaitGroup
	wg.Go(func() {
		defer themes.Close()
		defer set.Close()
		for {
			select {
			case <-ctx.Done():
				return
			case <-themes.C():
				undos.Recheck(ctx)
			case <-set.C():
				undos.Recheck(ctx)
			}
		}
	})
	return func() {
		cancel()
		wg.Wait()
	}
}
