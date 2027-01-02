package thread

import (
	"fmt"
	"slices"
	"testing"
	"time"
)

func change(id string) ChangeLine {
	return ChangeLine{UndoID: id, Command: "workspace.rename", Label: "Renamed " + id, MadeAt: time.UnixMilli(1_800_000_000_000), ExpiresAt: time.UnixMilli(1_800_000_600_000)}
}

// changesOf is the undo ids that each changes item of thread id lists, in order.
func (e *env) changesOf(id string) [][]string {
	e.t.Helper()
	var out [][]string
	for _, it := range e.items(id).Items {
		if it.Kind != KindChanges {
			continue
		}
		var ids []string
		for _, c := range it.Changes.Entries {
			ids = append(ids, c.UndoID)
		}
		out = append(out, ids)
	}
	return out
}

func (e *env) show(id string, c ChangeLine) {
	e.t.Helper()
	if err := e.m.ShowChange(e.ctx(), id, c); err != nil {
		e.t.Fatal(err)
	}
}

// A turn's changes share one item, rewritten per change. Those between two turns join the last
// turn's; the next message starts another. One that an item shows already (a card's) is not listed.
func TestShowChangeOneItemPerTurn(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	s := e.connected(CreateOptions{NoProject: true})
	e.putItems(s.ID, Item{ID: "u1", Kind: KindUserMessage, Text: "tidy up"}, Item{ID: "m1/0", Kind: KindAssistantText, Text: "on it"})
	e.show(s.ID, change("u-1"))
	e.putItems(s.ID, Item{ID: "t1", Kind: KindToolCall, Tool: &ToolCall{Name: "Bash", Status: ToolDone}})
	e.show(s.ID, change("u-2"))
	e.putItems(s.ID, Item{ID: "turn-1", Kind: KindTurnEnd, Turn: &TurnEnd{Subtype: "success"}})
	e.show(s.ID, change("u-3")) // a page's act between turns
	e.show(s.ID, change("u-3")) // listed once
	card, err := e.m.ShowTheme(e.ctx(), s.ID, ThemeCard{File: oceanDusk(t), Applied: true, Previous: "catppuccin-mocha", UndoID: "u-card"})
	if err != nil {
		t.Fatal(err)
	}
	e.show(s.ID, change(card.Undo.ID))
	e.putItems(s.ID, Item{ID: "u2", Kind: KindUserMessage, Text: "and the rest"})
	e.show(s.ID, change("u-4"))
	want := [][]string{{"u-1", "u-2", "u-3"}, {"u-4"}}
	if got := e.changesOf(s.ID); !slices.EqualFunc(got, want, slices.Equal) {
		t.Fatalf("changes items = %q; want %q", got, want)
	}
	e.restart()
	if got := e.changesOf(s.ID); !slices.EqualFunc(got, want, slices.Equal) {
		t.Fatalf("after a restart = %q; want %q", got, want)
	}
}

// An item lists the last MaxChanges and counts the rest, so that a busy thread writes one row of a
// bounded size.
func TestShowChangeBounded(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	s := e.connected(CreateOptions{NoProject: true})
	e.putItems(s.ID, Item{ID: "u1", Kind: KindUserMessage, Text: "rename them all"})
	for i := range MaxChanges + 3 {
		e.show(s.ID, change(fmt.Sprintf("u-%d", i)))
	}
	var ch *ChangeLines
	for _, it := range e.items(s.ID).Items {
		if it.Kind == KindChanges {
			ch = it.Changes
		}
	}
	if ch == nil || len(ch.Entries) != MaxChanges || ch.Dropped != 3 || ch.Entries[0].UndoID != "u-3" {
		t.Fatalf("changes = %d entries from %s, %d dropped", len(ch.Entries), ch.Entries[0].UndoID, ch.Dropped)
	}
}

// A change says what its undo did wherever it shows, in a fork's copy too: what a run left, and then
// undone, which clears that.
func TestMarkUndoEveryCopy(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	s := e.connected(CreateOptions{Name: "base"})
	e.resumable(s.ID)
	e.putItems(s.ID, Item{ID: "u1", Kind: KindUserMessage, Text: "tidy up"})
	e.show(s.ID, change("u-1"))
	e.show(s.ID, change("u-2"))
	f, err := e.m.Fork(e.ctx(), s.ID, ForkOptions{})
	if err != nil {
		t.Fatal(err)
	}
	entry := func(id, undo string) ChangeLine {
		t.Helper()
		for _, it := range e.items(id).Items {
			if it.Changes != nil {
				for _, c := range it.Changes.Entries {
					if c.UndoID == undo {
						return c
					}
				}
			}
		}
		t.Fatalf("thread %s shows no %s", id, undo)
		return ChangeLine{}
	}
	if err := e.m.MarkUndo(e.ctx(), "u-1", false, "Left as it is: the name is Shop now"); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{s.ID, f.ID} {
		if c := entry(id, "u-1"); c.Undone || c.Note != "Left as it is: the name is Shop now" {
			t.Errorf("%s after a partial run: %+v", id, c)
		}
	}
	if err := e.m.MarkUndo(e.ctx(), "u-1", true, ""); err != nil {
		t.Fatal(err)
	}
	e.restart()
	for _, id := range []string{s.ID, f.ID} {
		if c := entry(id, "u-1"); !c.Undone || c.Note != "" {
			t.Errorf("%s once undone: %+v", id, c)
		}
		if c := entry(id, "u-2"); c.Undone || c.Note != "" {
			t.Errorf("%s: the other change is marked %+v", id, c)
		}
	}
}
