package pageop

import (
	"context"
	"time"

	"github.com/alexwaumann/code-foundry/internal/publicrecord"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.ThreadRemoved, threadRemoved{d}) })
}

// threadRemoved is what the store keeps of the threads that were removed.
type threadRemoved struct{ Deps }

func (threadRemoved) Normalize(*pageapi.None) error { return nil }

func (p threadRemoved) Read(ctx context.Context, _ pageapi.None) (out pageapi.RemovedThreads, err error) {
	list, err := p.Threads.ListRemoved(ctx, thread.ListOptions{All: true})
	for _, r := range list {
		gone := publicrecord.Removed(p.Threads.messages.Removed(r))
		out.Threads = append(out.Threads, gone)
	}
	return out, storeError(err)
}

// Nothing says when the store forgets one, which is a day later.
func (p threadRemoved) Changes(pageapi.None) []plugin.Change {
	return []plugin.Change{
		plugin.On(p.Bus, func(e thread.Event) bool { _, removed := e.(thread.Removed); return removed }),
		plugin.Every(10 * time.Minute),
	}
}
