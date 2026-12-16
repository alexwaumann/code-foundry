package pageop

import (
	"context"
	"time"

	"github.com/alexwaumann/code-foundry/internal/store/plugin"
)

// calmly is how long a watch of something that moves in bursts waits between two reads.
const calmly = 100 * time.Millisecond

// calm is change at most once each calmly. The first of a burst passes at once and the last is
// never lost, so a value is at most that late.
func calm(change plugin.Change) plugin.Change {
	return func(ctx context.Context, changed func()) error {
		moved := make(chan struct{}, 1)
		if err := change(ctx, func() {
			select {
			case moved <- struct{}{}:
			default:
			}
		}); err != nil {
			return err
		}
		go func() {
			for {
				select {
				case <-ctx.Done():
					return
				case <-moved:
					changed()
				}
				select {
				case <-ctx.Done():
					return
				case <-time.After(calmly):
				}
			}
		}()
		return nil
	}
}
