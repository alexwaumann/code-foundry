package pageop

import (
	"context"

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
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.MemoryGet, memoryGet{d}) })
}

// memoryGet is the app's memory.
type memoryGet struct{ Deps }

func (memoryGet) Normalize(*pageapi.None) error { return nil }

func (p memoryGet) Read(context.Context, pageapi.None) (pageapi.AppMemory, error) {
	snap := p.Memory.Load()
	out := pageapi.AppMemory{
		Entries: make([]pageapi.MemoryEntry, len(snap.Entries)), Injected: snap.Injected, InjectedBytes: snap.InjectedBytes,
		MaxEntries: memory.MaxEntries, MaxBytes: memory.MaxBytes, MaxEntryChars: memory.MaxEntryChars, Dir: p.Memory.Dir(), Error: snap.Err,
	}
	for i, e := range snap.Entries {
		out.Entries[i] = pageapi.MemoryEntry{
			ID: e.ID(), Index: e.Index, Text: e.Text, File: e.File, CreatedAt: utc(e.Created), ThreadID: e.ThreadID, ThreadName: e.ThreadName,
			Injected: e.Injected, LeftOut: closed[pageapi.MemoryLeftOut](e.LeftOut),
		}
	}
	return out, nil
}

// Changes are the store's, which also follows the folder itself.
func (p memoryGet) Changes(pageapi.None) []plugin.Change {
	return []plugin.Change{plugin.On[memory.Event](p.Bus, nil)}
}
