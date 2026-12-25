package pageapi

import "time"

// MemoryList is memory.list.
var MemoryList = watch[None, AppMemory]("memory.list", AnyPage, "The user's standing preferences, which every thread is given when it starts. The user changes them with code-foundry memory add and remove, in Settings, or by editing the files.")

// AppMemory is memory.list's result.
type AppMemory struct {
	Items         []MemoryEntry `json:"items" doc:"All of them in order, also those that threads are not given."`
	Injected      int           `json:"injected" doc:"How many of them threads are given."`
	InjectedBytes int           `json:"injectedBytes"`
	MaxEntries    int           `json:"maxEntries" doc:"At most how many threads are given."`
	MaxBytes      int           `json:"maxBytes" doc:"At most how many bytes those have together."`
	MaxEntryChars int           `json:"maxEntryChars" doc:"At most how many characters one has."`
	Dir           string        `json:"dir" doc:"The folder they are in, a file each. file.read refuses it."`
	Error         string        `json:"error,omitempty" doc:"Why the folder could not be read. entries is then what was read before."`
}

// MemoryLeftOut is why an entry is not given to threads.
type MemoryLeftOut string

func (MemoryLeftOut) Values() []string { return []string{"too-long", "entries", "bytes"} }

// MemoryEntry is one of the user's preferences.
type MemoryEntry struct {
	ID         string        `json:"id"`
	Index      int           `json:"index" doc:"Its place, from 1."`
	Text       string        `json:"text"`
	File       string        `json:"file" doc:"Its file's name in dir."`
	CreatedAt  time.Time     `json:"createdAt,omitzero" doc:"Left out for a file that does not say."`
	ThreadID   string        `json:"threadId,omitempty" doc:"The thread that added it. Left out if the user did."`
	ThreadName string        `json:"threadName,omitempty" doc:"That thread's name then."`
	Injected   bool          `json:"injected" doc:"Threads are given it."`
	LeftOut    MemoryLeftOut `json:"leftOut,omitempty" doc:"Why not: it is too long itself, or there are too many entries or too many bytes before it."`
}

// MemoryAdded is memory.add's result.
type MemoryAdded struct {
	Entry MemoryEntry `json:"entry" doc:"As memory.list has it."`
	Added bool        `json:"added" doc:"false: the memory had it already, and nothing changed."`
}

// MemoryRemoved is memory.remove's result.
type MemoryRemoved struct {
	Items []MemoryEntry `json:"items" doc:"The entries as they were: one, or with all every one."`
}
