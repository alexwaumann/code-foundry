// Package composer holds what composer.stage puts in a thread's composer until a composer of that
// thread in an app window takes it (composer.take): a page, a thread or the user's terminal may
// stage for a thread that no window shows, and while no window is open. What a window takes is
// its draft from then on, which outlives a reload of the window as the user's own drafts do.
//
// It is kept in memory only, like the user's unsaved text (internal/store/unsaved): it is a
// message the user has not read yet, and its quotes are of files that may be secret. A restart
// of the daemon drops what no window has taken; the staged files of its attachments stay in the
// attachments folder until that folder's age limit takes them.
package composer

import (
	"errors"
	"maps"
	"slices"
	"sync"
)

// MostHeld is how many stagings one thread holds that no window has taken yet.
const MostHeld = 32

// ErrFull: the thread holds MostHeld stagings already.
var ErrFull = errors.New("full")

// Attachment is a file staged for a message (internal/store/thread StageAttachmentFile).
type Attachment struct {
	// Path is the staged copy, in the attachments folder.
	Path string `json:"path"`
	// Name is the name of the file it was copied from.
	Name string `json:"name"`
}

// Staged is what one composer.stage put in a thread's composer.
type Staged struct {
	// Text goes on a new line after the draft: a quote with its source, then the words.
	Text        string       `json:"text"`
	Attachments []Attachment `json:"attachments"`
}

// Store holds stagings by thread, in the order they came.
type Store struct {
	mu   sync.Mutex
	held map[string][]Staged
}

// New returns an empty store.
func New() *Store { return &Store{held: map[string][]Staged{}} }

// Put holds s for thread, after what it holds already. ErrFull when it holds MostHeld.
func (s *Store) Put(thread string, st Staged) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.held[thread]) >= MostHeld {
		return ErrFull
	}
	s.held[thread] = append(s.held[thread], st)
	return nil
}

// Take gives what thread holds, the oldest first, and holds it no longer. Empty, never nil, when
// there is nothing.
func (s *Store) Take(thread string) []Staged {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := s.held[thread]
	delete(s.held, thread)
	if out == nil {
		return []Staged{}
	}
	return out
}

// Held is how many stagings thread holds.
func (s *Store) Held(thread string) int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.held[thread])
}

// Holding lists the threads that hold a staging, in no order.
func (s *Store) Holding() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return slices.Collect(maps.Keys(s.held))
}
