package daemon

import (
	"sync"

	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

// layoutCreators is the layout store's Creators (docs/notes/linked-tabs-ownership.md): each
// thread whose creator still exists, mapped to that creator. An archived creator exists; a
// removed one is not in the snapshot, so its children are their own leads, as the sidebar has
// them (gui lib/inSidebar.ts leadOf). The map is built once per thread snapshot (snapshots are
// immutable and replaced on every change) and shared read-only by every op until the next.
func layoutCreators(snap func() *thread.Snapshot) func() map[string]string {
	var mu sync.Mutex
	var from *thread.Snapshot
	var built map[string]string
	return func() map[string]string {
		s := snap()
		if s == nil {
			return nil
		}
		mu.Lock()
		defer mu.Unlock()
		if s != from {
			from, built = s, creatorsOf(s)
		}
		return built
	}
}

// creatorsOf maps each thread of s with a CreatedBy that names a thread of s to that creator.
func creatorsOf(s *thread.Snapshot) map[string]string {
	exists := make(map[string]bool, len(s.Threads))
	for _, t := range s.Threads {
		exists[t.ID] = true
	}
	out := map[string]string{}
	for _, t := range s.Threads {
		if t.CreatedBy != "" && exists[t.CreatedBy] {
			out[t.ID] = t.CreatedBy
		}
	}
	return out
}
