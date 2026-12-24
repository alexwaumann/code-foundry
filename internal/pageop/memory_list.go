package pageop

import (
	"context"

	"github.com/alexwaumann/code-foundry/internal/publicrecord"
	"github.com/alexwaumann/code-foundry/internal/store/memory"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// Memory is the user's standing preferences (*memory.Store).
type Memory interface {
	Load() *memory.Snapshot
	Dir() string
}

var _ Memory = (*memory.Store)(nil)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.MemoryList, memoryList{d}) })
}

// memoryList is the app's memory.
type memoryList struct{ Deps }

func (memoryList) Normalize(*pageapi.None) error { return nil }

func (p memoryList) Read(context.Context, pageapi.None) (pageapi.AppMemory, error) {
	snap := p.Memory.Load()
	out := pageapi.AppMemory{
		Items: make([]pageapi.MemoryEntry, len(snap.Entries)), Injected: snap.Injected, InjectedBytes: snap.InjectedBytes,
		MaxEntries: memory.MaxEntries, MaxBytes: memory.MaxBytes, MaxEntryChars: memory.MaxEntryChars, Dir: p.Memory.Dir(), Error: snap.Err,
	}
	for i, e := range snap.Entries {
		out.Items[i] = publicrecord.MemoryEntry(e)
	}
	return out, nil
}

// Changes are the store's, which also follows the folder itself.
func (p memoryList) Changes(pageapi.None) []plugin.Change {
	return []plugin.Change{plugin.On[memory.Event](p.Bus, nil)}
}
