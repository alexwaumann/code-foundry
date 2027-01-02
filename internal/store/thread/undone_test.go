package thread

import (
	"errors"
	"testing"
)

// An item that carries an undo says so, is marked undone once the undo put the change back, and
// keeps that after a restart; an undo no item carries is refused.
func TestMarkUndone(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	s := e.connected(CreateOptions{NoProject: true})
	card, err := e.m.ShowTheme(e.ctx(), s.ID, ThemeCard{File: oceanDusk(t), Applied: true, Previous: "catppuccin-mocha", UndoID: "u-0123456789ab"})
	if err != nil {
		t.Fatal(err)
	}
	if card.Undo == nil || card.Undo.ID != "u-0123456789ab" || card.Undo.Undone {
		t.Fatalf("the card carries %+v", card.Undo)
	}
	if err := e.m.MarkUndone(e.ctx(), s.ID, "u-ffffffffffff"); !errors.Is(err, ErrNotFound) {
		t.Errorf("an undo no item carries: %v", err)
	}
	if err := e.m.MarkUndone(e.ctx(), s.ID, "u-0123456789ab"); err != nil {
		t.Fatal(err)
	}
	e.restart()
	snap, err := e.m.Items(e.ctx(), s.ID)
	if err != nil {
		t.Fatal(err)
	}
	for _, it := range snap.Items {
		if it.ID == card.ID && (it.Undo == nil || !it.Undo.Undone) {
			t.Errorf("after a restart the card carries %+v", it.Undo)
		}
	}
}
