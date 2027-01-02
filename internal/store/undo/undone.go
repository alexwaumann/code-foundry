package undo

import "context"

// OnUndone is told, before End returns, of each undo that ended used with everything it took back
// as before, whoever used it (undo.run, from a toast, the palette, the command line or a thread),
// and at start of a run that a crash cut once it finds it done (Settle). What shows the undo beside
// the change, as a theme card in a thread does, says "Undone" from then on: before undo.run
// answers, so that a page reads its own write. Call it before Settle.
func (m *Manager) OnUndone(f func(ctx context.Context, u Undo)) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.onUndone = f
}

// allBack reports whether every part of u stands as before the change.
func allBack(ctx context.Context, rules Rules, u Undo) bool {
	if rules == nil || len(u.Parts) == 0 {
		return false
	}
	for _, p := range u.Parts {
		if w, _ := rules.Stands(ctx, u, p); w != AsBefore {
			return false
		}
	}
	return true
}

func (m *Manager) undone(ctx context.Context, u Undo) {
	m.mu.Lock()
	f := m.onUndone
	m.mu.Unlock()
	if f != nil {
		f(ctx, u)
	}
}
