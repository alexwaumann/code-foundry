package publicrecord

import (
	"time"

	"github.com/alexwaumann/code-foundry/internal/store/memory"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// MemoryEntry is one of the user's standing preferences, as memory.list and the memory commands
// give it.
func MemoryEntry(e memory.Entry) pageapi.MemoryEntry {
	return pageapi.MemoryEntry{
		ID: e.ID(), Index: e.Index, Text: e.Text, File: e.File, CreatedAt: In(e.Created, time.UTC), ThreadID: e.ThreadID, ThreadName: e.ThreadName,
		Injected: e.Injected, LeftOut: Closed[pageapi.MemoryLeftOut](e.LeftOut),
	}
}
