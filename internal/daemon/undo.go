package daemon

import (
	"context"
	"sync"
	"time"

	"github.com/alexwaumann/code-foundry/internal/store/undo"
)

// undoSweep is how often the undos whose time ran out are ended (undo.Manager.Sweep).
const undoSweep = time.Minute

// startUndoSweep ends the undos whose time ran out, each minute, until the daemon stops. What
// a crash left is settled before (undo.Manager.Settle), at start.
func startUndoSweep(ctx context.Context, undos *undo.Manager) func() {
	ctx, cancel := context.WithCancel(ctx)
	var wg sync.WaitGroup
	wg.Go(func() {
		tick := time.NewTicker(undoSweep)
		defer tick.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-tick.C:
				undos.Sweep(ctx)
			}
		}
	})
	return func() {
		cancel()
		wg.Wait()
	}
}
