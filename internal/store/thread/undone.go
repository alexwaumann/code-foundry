package thread

import (
	"context"
	"fmt"
)

// An item can carry the undo of the change it shows (a theme card's save), so that it says
// "Undone" for as long as the thread is kept, after the undo itself has ended and been forgotten:
// whoever takes the change back (the card, a toast, the palette, the command line), the item is
// marked (MarkUndone).

// ItemUndo is the undo of the change an item shows.
type ItemUndo struct {
	// ID is the undo's id (internal/store/undo).
	ID string `json:"id"`
	// Undone: the undo was used, and put the change back.
	Undone bool `json:"undone,omitempty"`
}

// MarkUndone marks the item of thread id that carries the undo undoID as undone. ErrNotFound when
// the thread has no such item (removed since, or one that carries no undo).
func (m *Manager) MarkUndone(ctx context.Context, id, undoID string) error {
	log, err := m.thread(ctx, id)
	if err != nil {
		return err
	}
	itemID := ""
	for _, it := range log.snapshot().Items {
		if it.Undo != nil && it.Undo.ID == undoID {
			itemID = it.ID
			break
		}
	}
	w := itemWriter{log: log, save: func(it Item) { m.saveItem(id, it) }}
	if _, ok := w.change(itemID, func(it *Item) {
		if it.Undo != nil {
			it.Undo = &ItemUndo{ID: it.Undo.ID, Undone: true}
		}
	}); !ok {
		return fmt.Errorf("%w: no item of thread %s carries the undo %s", ErrNotFound, id, undoID)
	}
	return nil
}
