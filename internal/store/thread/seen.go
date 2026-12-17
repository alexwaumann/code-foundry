package thread

import (
	"maps"
	"slices"
)

// The moment the user sees a thread: a viewer opening while presence is attended, or presence
// rising with the thread open (attended.go), the acknowledge points of a finished turn.

// AddSeenHook adds a function told each time the user sees a thread (seenLocked) and
// returns the func that removes it. Hooks are called with the store's lock held: they
// must not call back into the thread store.
func (m *Manager) AddSeenHook(f func(threadID string)) (remove func()) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.seenHooks == nil {
		m.seenHooks = map[uint64]func(string){}
	}
	m.seenHookID++
	id := m.seenHookID
	m.seenHooks[id] = f
	return func() {
		m.mu.Lock()
		defer m.mu.Unlock()
		delete(m.seenHooks, id)
	}
}

// seenHookLocked tells the seen hooks, in the order they were added, that the user sees
// rec. m.mu held.
func (m *Manager) seenHookLocked(rec *record) {
	for _, id := range slices.Sorted(maps.Keys(m.seenHooks)) {
		m.seenHooks[id](rec.s.ID)
	}
}
