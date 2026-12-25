package api

import (
	"context"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/store/memory"
)

// MemoryStore is the app memory (*memory.Store) as the EventService memory source reads it.
// Writes are the memory.* commands', and memory.list reads the store itself.
type MemoryStore interface {
	// Load reads the memory now (publishing a change it finds) and returns its snapshot.
	Load() *memory.Snapshot
	// Snapshot is the memory as last read.
	Snapshot() *memory.Snapshot
	// Dir is the memory directory.
	Dir() string
}

var _ MemoryStore = (*memory.Store)(nil)

// memorySource is EventService's memory source: the whole memory, on connect and per
// change.
type memorySource struct {
	store MemoryStore
	bus   *bus.Bus
}

func (memorySource) kind() v1.EventSource { return v1.EventSource_EVENT_SOURCE_MEMORY }

func (s memorySource) topics() []topic {
	dir := s.store.Dir()
	return []topic{busTopic(s.bus, watchBuffer, func(ev memory.Event) *v1.Event {
		if m := memoryEventToProto(ev, dir); m != nil {
			return &v1.Event{Event: &v1.Event_Memory{Memory: m}}
		}
		return nil
	})}
}

// snapshot reads the memory now: a hand edit since the last read is in it (and, being a
// change, also goes out as a live event, which carries the same state).
func (s memorySource) snapshot(context.Context) []*v1.Event {
	return []*v1.Event{{Event: &v1.Event_Memory{Memory: memoryEventToProto(s.store.Load(), s.store.Dir())}}}
}

// memoryEventToProto converts a bus event to the wire event (nil for one it does not
// know).
func memoryEventToProto(ev memory.Event, dir string) *v1.MemoryEvent {
	snap, ok := ev.(*memory.Snapshot)
	if !ok || snap == nil {
		return nil
	}
	return &v1.MemoryEvent{Snapshot: memorySnapshotToProto(snap, dir)}
}

func memorySnapshotToProto(snap *memory.Snapshot, dir string) *v1.MemorySnapshot {
	out := &v1.MemorySnapshot{
		Injected: int32(snap.Injected), InjectedBytes: int32(snap.InjectedBytes),
		MaxEntries: memory.MaxEntries, MaxBytes: memory.MaxBytes, MaxEntryChars: memory.MaxEntryChars,
		Dir: dir, Error: snap.Err, Version: snap.Version,
	}
	for _, e := range snap.Entries {
		m := &v1.MemoryEntry{
			Index: int32(e.Index), Id: e.ID(), Text: e.Text, File: e.File,
			ThreadId: e.ThreadID, ThreadName: e.ThreadName, Injected: e.Injected, LeftOut: e.LeftOut,
		}
		m.Created = timestamp(e.Created)
		out.Entries = append(out.Entries, m)
	}
	return out
}
