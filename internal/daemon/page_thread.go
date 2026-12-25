package daemon

import (
	"context"

	"github.com/alexwaumann/code-foundry/internal/api"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

// liveThread is a thread that a page may act for: one the store has, not archived and not being
// removed. A removed thread is not in it.
func liveThread(threads *thread.Manager) api.LiveThread {
	return func(ctx context.Context, id string) bool {
		t, err := threads.Get(ctx, id)
		return err == nil && t.ArchivedAt.IsZero() && !t.Removing
	}
}
