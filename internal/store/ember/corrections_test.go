package ember

import (
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

func TestCorrectionsAcrossEpochs(t *testing.T) {
	e := newEnv(t)
	e.set(on)
	id := e.resident().ID
	const old = "Use violet staging"
	const gone = "Orbit seven"
	bookmarked, err := e.s.AddMemory(MemoryEntry{Kind: "project", Text: old, Source: "Ember chat · first"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := e.s.Remember(gone); err != nil {
		t.Fatal(err)
	}
	note := entries(t, e.s)[1]
	items := []thread.Item{
		{ID: "first", Kind: thread.KindUserMessage, CreatedAt: e.clock(), Text: "Use the old machine for tests"},
		{ID: "confirmation", Kind: thread.KindAssistantText, CreatedAt: e.clock(), Text: "Will use the former server."},
		{ID: "end1", Kind: thread.KindTurnEnd},
		{ID: "second", Kind: thread.KindUserMessage, CreatedAt: e.clock(), Text: "Please USE   violet staging!"},
		{ID: "third", Kind: thread.KindAssistantText, CreatedAt: e.clock(), Text: "Noted: Orbit seven."},
		{ID: "end", Kind: thread.KindTurnEnd},
		{ID: "other", Kind: thread.KindUserMessage, CreatedAt: e.clock(), Text: "Keep the separate decision"},
	}
	e.threads.PutItems(id, items...)
	seed, err := e.s.buildSeed(t.Context(), id)
	if err != nil || !strings.Contains(seed.prefix, "old machine") {
		t.Fatalf("initial seed: %v %q", err, seed.prefix)
	}
	e.s.keepConsolidation("20261020T150000Z-input.md", gone)
	corrected, err := e.s.EditMemory(MemoryEntry{ID: bookmarked.ID, Kind: "project", Text: "Use the new machine"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := e.s.ForgetMemory(t.Context(), note.ID); err != nil {
		t.Fatal(err)
	}
	checkClean := func(name, text string) {
		t.Helper()
		for _, word := range []string{"violet", "orbit", "old machine", "former server", correctionMarker} {
			if strings.Contains(strings.ToLower(text), word) {
				t.Fatalf("%s retained %q", name, word)
			}
		}
	}
	checkClean("waiting seed", e.s.RefreshSeed(seed.prefix))
	e.s.Close()
	reopened, err := New(t.Context(), e.opts)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	if e.resident().ID != id {
		t.Fatal("created a new resident")
	}
	for i := range 2 {
		e.advance(time.Minute)
		items = append(items, thread.Item{ID: "new" + string(rune('a'+i)), Kind: thread.KindUserMessage, CreatedAt: e.clock(), Text: "Keep the separate decision"})
		e.threads.PutItems(id, items...)
		e.mu.Lock()
		e.answer = "# Memory\n## Decisions\n- The user said **USE violet STAGING**.\n- Prior: orbit\n  SEVEN!\n- Separate decision\n"
		e.mu.Unlock()
		status, err := reopened.Reseed(t.Context())
		if err != nil || status.LastConsolidationError != "" {
			t.Fatalf("reseed %d: %+v, %v", i, status, err)
		}
		got := entries(t, reopened)
		if len(got) != 2 || !slices.Contains(got, corrected) || got[0].Text != "Separate decision" {
			t.Fatalf("wrong memory: %+v", got)
		}
		checkClean("seed", e.resident().SeedPrefix)
		checkClean("refreshed seed", reopened.RefreshSeed(e.resident().SeedPrefix))
		input := e.prompts[i]
		checkClean("consolidation", input)
		if !strings.Contains(input, "Keep the separate decision") {
			t.Fatal("unrelated chat was dropped")
		}
	}
	b, err := os.ReadFile(filepath.Join(e.dir, memoryFile))
	if err != nil || !strings.Contains(string(b), correctionMarker) {
		t.Fatalf("missing correction: %v", err)
	}
	checkClean("memory", strings.ReplaceAll(string(b), correctionMarker, ""))
	files, err := os.ReadDir(filepath.Join(e.dir, consolDir))
	if err != nil || len(files) != 4 {
		t.Fatalf("debug files: %v %v", files, err)
	}
	for _, f := range files {
		checkClean(f.Name(), reopened.readFile(filepath.Join(consolDir, f.Name())))
	}
	h, err := reopened.Recall(t.Context(), "first")
	if err != nil || h.Entries[0].Text != items[0].Text || h.Entries[1].Text != items[1].Text {
		t.Fatalf("history changed: %+v, %v", h, err)
	}
	// Explicit add (including the drawer's Undo) and a deliberate dated
	// note win, while the model still cannot create a second copy of either.
	if _, err := reopened.AddMemory(MemoryEntry{Text: old, Kind: "working"}); err != nil {
		t.Fatal(err)
	}
	if _, err := reopened.Remember(gone); err != nil {
		t.Fatal(err)
	}
	e.advance(time.Minute)
	e.threads.PutItems(id, thread.Item{ID: "again", Kind: thread.KindUserMessage, CreatedAt: e.clock(), Text: "Another turn"})
	if st, err := reopened.Reseed(t.Context()); err != nil || st.LastConsolidationError != "" {
		t.Fatalf("reseed: %v %+v", err, st)
	}
	got := entries(t, reopened)
	if len(got) != 4 || got[2].Text != old || got[3].Text != gone {
		t.Errorf("explicit re-teaching lost: %+v", got)
	}
}

func TestCorrectionValidation(t *testing.T) {
	var c corrections
	c.exclude(MemoryEntry{Text: "Thé and toast"})
	for _, tc := range []struct {
		text  string
		match bool
	}{
		{"**THÉ** and    toast!", true},
		{"Use `thé` and ~~toast~~", true},
		{"Use thé and\ntoast now", true},
		{"thé and toasted", false},
		{"Thé with toast", false},
	} {
		if c.matches(tc.text) != tc.match {
			t.Errorf("match %q", tc.text)
		}
	}
	if _, err := c.filterSummary("# Memory\nThé and toast in prose"); err == nil {
		t.Fatal("accepted a prose echo")
	}
	for _, s := range []string{c.encode("# Memory\n"), "# Memory\n" + correctionMarker + "{} -->\n"} {
		if _, err := ValidMemory(s); err == nil {
			t.Fatal("model could write correction metadata")
		}
	}
	damaged := "# Memory\n" + correctionMarker + "invalid -->\n"
	if _, err := parseMemory(damaged); !errors.Is(err, ErrFailedPrecondition) {
		t.Fatalf("damaged: %v", err)
	}
	if strings.Contains(Prefix(damaged, "", "", ""), correctionMarker) {
		t.Fatal("leaked metadata")
	}
}

func TestEditDropsRepeatedQuote(t *testing.T) {
	e := newEnv(t)
	fact, err := e.s.AddMemory(MemoryEntry{Kind: "personal", Text: "Old color", Source: "You asked for OLD COLOR."})
	if err != nil {
		t.Fatal(err)
	}
	fact.Text = "New color"
	edited, err := e.s.EditMemory(fact)
	if err != nil || edited.Source != "Edited in Ember" || edited.Date != fact.Date {
		t.Fatalf("edit: %+v, %v", edited, err)
	}
	if strings.Contains(strings.ToLower(e.s.readFile(memoryFile)), "old color") {
		t.Fatal("kept the old fact in its attribution")
	}
}
