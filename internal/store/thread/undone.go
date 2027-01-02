package thread

import (
	"context"
	"fmt"
)

// An item can carry the undo of the change it shows (a theme card's save, the entries of a changes
// item), so that it says "Undone" for as long as the thread is kept, after the undo itself has
// ended and been forgotten: whoever takes the change back (the item's button, a toast, the
// palette, the command line, a thread), the item is marked (MarkUndo).

// ItemUndo is the undo of the change an item shows.
type ItemUndo struct {
	// ID is the undo's id (internal/store/undo).
	ID string `json:"id"`
	// Undone: the undo was used, and put the change back.
	Undone bool `json:"undone,omitempty"`
}

// MarkUndo marks what shows the change of undoID, in every thread that shows it (a fork shows
// its parent's): undone once its undo put the change back, or else what its last use said (a
// changes item's ChangeLine.Note). ErrNotFound when no item shows it: most undos have none.
func (m *Manager) MarkUndo(ctx context.Context, undoID string, undone bool, note string) error {
	if undoID == "" {
		return fmt.Errorf("%w: no undo", ErrInvalidArgument)
	}
	threads, err := m.threadsShowing(ctx, undoID)
	if err != nil {
		return err
	}
	marked := false
	for _, id := range threads {
		log, err := m.thread(ctx, id)
		if err != nil {
			continue // deleted since
		}
		w := itemWriter{log: log, save: func(it Item) { m.saveItem(id, it) }}
		for _, it := range log.snapshot().Items {
			if !carries(it, undoID) {
				continue
			}
			if _, ok := w.change(it.ID, func(it *Item) { markUndo(it, undoID, undone, note) }); ok {
				marked = true
			}
		}
	}
	if !marked {
		return fmt.Errorf("%w: no item shows the undo %s", ErrNotFound, undoID)
	}
	return nil
}

// markUndo is it with the undo undoID marked. Items are values: what it points to is replaced.
func markUndo(it *Item, undoID string, undone bool, note string) {
	if it.Undo != nil && it.Undo.ID == undoID && undone {
		it.Undo = &ItemUndo{ID: undoID, Undone: true}
	}
	if it.Changes == nil {
		return
	}
	ch := &ChangeLines{Entries: make([]ChangeLine, len(it.Changes.Entries)), Dropped: it.Changes.Dropped}
	for i, c := range it.Changes.Entries {
		if c.UndoID == undoID {
			c.Undone = c.Undone || undone
			c.Note = note
			if c.Undone {
				c.Note = ""
			}
		}
		ch.Entries[i] = c
	}
	it.Changes = ch
}

// showingKinds is the WHERE of the partial index thread_items_undo_kinds (migration 0082), word for
// word: SQLite uses a partial index only for a query whose WHERE implies the index's, and a bound
// parameter in place of a kind would not. TestThreadsShowingUsesItsIndex holds it.
const showingKinds = `kind IN ('theme', 'changes')`

// threadsShowing are the threads with an item that shows the change of undoID, as the database
// has them: an undo names no thread (a page's is its plugin's), and a fork's copy is another.
func (m *Manager) threadsShowing(ctx context.Context, undoID string) ([]string, error) {
	rows, err := m.opts.DB.QueryContext(ctx, threadsShowingQuery, `"`+undoID+`"`)
	if err != nil {
		return nil, fmt.Errorf("threads showing an undo: %w", err)
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, fmt.Errorf("threads showing an undo: %w", err)
		}
		out = append(out, id)
	}
	return out, rows.Err()
}

// threadsShowingQuery reads only the items of the two kinds that can show an undo, through their index.
const threadsShowingQuery = `SELECT DISTINCT thread_id FROM thread_items WHERE ` + showingKinds + ` AND instr(data, ?) > 0`
