package command_test

import (
	"encoding/json"
	"slices"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/db/dbtest"
	"github.com/alexwaumann/code-foundry/internal/store/ember"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// withUndos records the fixture's undos in a store of their own, as the daemon does.
func (f *emberFixture) withUndos(t *testing.T) *undo.Manager {
	t.Helper()
	m := undo.New(undo.Options{DB: dbtest.Open(t)})
	if err := command.RegisterUndo(f.reg, m, plugin.CommandErrorCode); err != nil {
		t.Fatal(err)
	}
	m.SetRules(f.reg.UndoRules())
	return m
}

func (f *emberFixture) memories(t *testing.T) []ember.MemoryEntry {
	t.Helper()
	got, err := f.store.MemoryEntries()
	if err != nil {
		t.Fatal(err)
	}
	return got
}

// A forget in the window has an exact undo that puts the line back, once; nothing that the
// window or undo.list shows of it has a word of the line.
func TestForgetMemoryUndo(t *testing.T) {
	f := newEmberFixture(t)
	m := f.withUndos(t)
	for _, text := range []string{"Staging runs on violet", "Reviews go to the second desk", "Ship on Thursdays"} {
		f.invoke(t, "ember.memory.add", map[string]string{"text": text, "kind": "project"})
	}
	before := f.memories(t)
	res, err := f.reg.Invoke(t.Context(), window, "ember.memory.remove", map[string]string{"id": before[1].ID})
	if err != nil {
		t.Fatal(err)
	}
	if res.Undo == nil || res.Undo.Label != "Forgot a memory" || res.Undo.Class != pageapi.UndoExact || res.Undo.Loses != "" {
		t.Fatalf("undo %+v", res.Undo)
	}
	list, err := m.List(t.Context(), undo.User)
	if err != nil || len(list) != 1 {
		t.Fatalf("undos %+v, %v", list, err)
	}
	// What undo.list answers of it: the row's fields without its parts.
	shown, _ := json.Marshal(command.PublicUndo(list[0]))
	if strings.Contains(strings.ToLower(string(shown)), "desk") {
		t.Errorf("undo.list shows %s", shown)
	}

	back, err := f.reg.Invoke(t.Context(), window, "undo.run", map[string]string{"undo": res.Undo.UndoID})
	if err != nil {
		t.Fatal(err)
	}
	if ran := back.JSON.(pageapi.UndoRan); !slices.Equal(ran.Done, []string{before[1].ID}) || len(ran.Refused) != 0 {
		t.Fatalf("ran %+v", ran)
	}
	if got := f.memories(t); !slices.Equal(got, before) {
		t.Errorf("memories %+v, want %+v", got, before)
	}
	if _, err := f.reg.Invoke(t.Context(), window, "undo.run", map[string]string{"undo": res.Undo.UndoID}); connectCode(err) != pageapi.NotFound {
		t.Errorf("a second undo: %v", err)
	}
}

// The undo leaves the line as it is where it changed since the forget.
func TestForgetMemoryUndoLeavesAChangedLine(t *testing.T) {
	f := newEmberFixture(t)
	m := f.withUndos(t)
	f.invoke(t, "ember.memory.add", map[string]string{"text": "Reviews go to the second desk", "kind": "project"})
	e := f.memories(t)[0]
	res, err := f.reg.Invoke(t.Context(), window, "ember.memory.remove", map[string]string{"id": e.ID})
	if err != nil {
		t.Fatal(err)
	}
	// Put back by another way, then changed.
	u, err := m.Get(t.Context(), res.Undo.UndoID, undo.User)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.store.RestoreMemory(u.Parts[0]); err != nil {
		t.Fatal(err)
	}
	f.invoke(t, "ember.memory.edit", map[string]string{"id": e.ID, "text": "Reviews go to anyone", "kind": "project"})

	back, err := f.reg.Invoke(t.Context(), window, "undo.run", map[string]string{"undo": res.Undo.UndoID})
	if err != nil {
		t.Fatal(err)
	}
	ran := back.JSON.(pageapi.UndoRan)
	if len(ran.Refused) != 1 || ran.Refused[0].Code != pageapi.Changed || back.ExitCode != 1 || strings.Contains(ran.Refused[0].Error, "desk") {
		t.Fatalf("ran %+v exit %d", ran, back.ExitCode)
	}
	if got := f.memories(t); len(got) != 1 || got[0].Text != "Reviews go to anyone" {
		t.Errorf("memories %+v", got)
	}
}
