package thread

import (
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"
)

// An item that carries an undo says so, is marked undone once the undo put the change back, and
// keeps that after a restart; an undo that nothing shows is refused.
func TestMarkUndoCard(t *testing.T) {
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
	if err := e.m.MarkUndo(e.ctx(), "u-ffffffffffff", true, ""); !errors.Is(err, ErrNotFound) {
		t.Errorf("an undo nothing shows: %v", err)
	}
	if err := e.m.MarkUndo(e.ctx(), "u-0123456789ab", true, ""); err != nil {
		t.Fatal(err)
	}
	e.restart()
	if it, _ := e.itemByID(s.ID, card.ID); it.Undo == nil || !it.Undo.Undone {
		t.Errorf("after a restart the card carries %+v", it.Undo)
	}
}

// Marking an undo reads only the items that can show one, through the partial index on their two
// kinds (migration 0082): the query's WHERE must name the kinds as the index does, word for word.
func TestThreadsShowingUsesItsIndex(t *testing.T) {
	t.Parallel()
	if want := fmt.Sprintf("kind IN ('%s', '%s')", KindTheme, KindChanges); showingKinds != want {
		t.Fatalf("showingKinds = %s, want %s", showingKinds, want)
	}
	e := newEnv(t)
	rows, err := e.m.opts.DB.QueryContext(e.ctx(), "EXPLAIN QUERY PLAN "+threadsShowingQuery, `"u-0123456789ab"`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var plan []string
	for rows.Next() {
		var id, parent, unused int
		var detail string
		if err := rows.Scan(&id, &parent, &unused, &detail); err != nil {
			t.Fatal(err)
		}
		plan = append(plan, detail)
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	if !slices.ContainsFunc(plan, func(d string) bool { return strings.Contains(d, "USING INDEX thread_items_undo_kinds") }) {
		t.Errorf("plan %q: want the search through thread_items_undo_kinds", plan)
	}
}
