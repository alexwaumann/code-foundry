package thread

import (
	"context"
	"fmt"
	"slices"
	"time"
)

// Changes: what a thread, or a page in its tab, did by its own act with an undo (internal/store/undo)
// shows in that thread, under the reply of the turn, with its Undo for the user, in place of a
// toast (the user's own acts keep theirs). A turn has one changes item, rewritten per change,
// so that a thread that renames forty things writes one row and its reader draws one block.
// The item outlives the undos, so that it still says what was done, and what was taken back,
// after they ended and were forgotten.

// KindChanges is the changes of a turn (ShowChange): Item.Changes lists them.
const KindChanges ItemKind = "changes"

// MaxChanges is how many changes an item lists; older ones are counted (ChangeLines.Dropped). As
// many undos of a principal are live at once (undo.MaxLive), so none dropped is live.
const MaxChanges = 50

// ChangeLines is a changes item's payload.
type ChangeLines struct {
	// Entries are the changes, the oldest first.
	Entries []ChangeLine `json:"entries"`
	// Dropped is how many older changes are no longer listed.
	Dropped int `json:"dropped,omitempty"`
}

// ChangeLine is one change with an undo.
type ChangeLine struct {
	// UndoID is the change's undo, which undo.run takes.
	UndoID string `json:"undo_id"`
	// Command is the verb that made it.
	Command string `json:"command"`
	// Label is what it did, Loses what its undo does not put back ("" for nothing), as the undo
	// says them.
	Label string `json:"label"`
	Loses string `json:"loses,omitempty"`
	// Page is what the user knows the page by whose own act it was; "" for the thread's.
	Page string `json:"page,omitempty"`
	// MadeAt is when it was made; ExpiresAt until when its undo can be used, zero for one that lasts
	// as long as what it puts back.
	MadeAt    time.Time `json:"made_at"`
	ExpiresAt time.Time `json:"expires_at,omitzero"`
	// Undone: its undo was used and put everything back, whoever used it.
	Undone bool `json:"undone,omitempty"`
	// Note is what the last run of its undo said when it did not put everything back: what it
	// left as it is and why, the undo live again for another press where the reason may pass.
	// A run that never started (a question declined) leaves none. "" once undone.
	Note string `json:"note,omitempty"`
}

// ShowChange puts c in thread id's current changes item, or starts one. Changes between two turns
// join the last turn's item: only a new message of the user or of another thread starts another.
// It shows nothing for an undo that an item of the thread carries already (a theme card's) or lists.
func (m *Manager) ShowChange(ctx context.Context, id string, c ChangeLine) error {
	if c.UndoID == "" {
		return fmt.Errorf("%w: a change without an undo", ErrInvalidArgument)
	}
	_, err := m.verbItem(ctx, id, func(Thread) (Item, error) {
		return Item{Kind: KindChanges, Changes: &ChangeLines{Entries: []ChangeLine{c}}}, nil
	}, func(w itemWriter) (Item, bool) {
		items := w.log.snapshot().Items
		if i := slices.IndexFunc(items, func(it Item) bool { return carries(it, c.UndoID) }); i >= 0 {
			return items[i], true
		}
		for i := len(items) - 1; i >= 0; i-- {
			it := items[i]
			if it.Kind == KindUserMessage {
				return Item{}, false
			}
			if it.Kind == KindChanges && it.Changes != nil {
				return w.change(it.ID, func(it *Item) { it.Changes = it.Changes.with(c) })
			}
		}
		return Item{}, false
	})
	return err
}

// with is ch and c, the oldest dropped past MaxChanges.
func (ch *ChangeLines) with(c ChangeLine) *ChangeLines {
	out := &ChangeLines{Entries: append(slices.Clone(ch.Entries), c), Dropped: ch.Dropped}
	if over := len(out.Entries) - MaxChanges; over > 0 {
		out.Entries = slices.Delete(out.Entries, 0, over)
		out.Dropped += over
	}
	return out
}

// carries reports whether it shows the change of undo: a card that carries it, or a changes item
// that lists it.
func carries(it Item, undo string) bool {
	if it.Undo != nil && it.Undo.ID == undo {
		return true
	}
	return it.Changes != nil && slices.ContainsFunc(it.Changes.Entries, func(c ChangeLine) bool { return c.UndoID == undo })
}
