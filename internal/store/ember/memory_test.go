package ember

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

func TestAddNote(t *testing.T) {
	tests := []struct {
		name, memory, want string
	}{
		{"empty file", "", "# Memory\n\n## Notes\n\n- n\n"},
		{"no notes section", "# Memory\n\n## People\n- Sam", "# Memory\n\n## People\n- Sam\n\n## Notes\n\n- n\n"},
		{"empty notes section", "# Memory\n\n## Notes\n", "# Memory\n\n## Notes\n\n- n\n"},
		{"after the last note", "# Memory\n\n## Notes\n\n- a\n- b\n", "# Memory\n\n## Notes\n\n- a\n- b\n- n\n"},
		{"notes before another section", "# Memory\n\n## Notes\n\n- a\n\n## People\n- Sam\n",
			"# Memory\n\n## Notes\n\n- a\n- n\n\n## People\n- Sam\n"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := AddNote(tt.memory, "- n"); got != tt.want {
				t.Errorf("AddNote =\n%q\nwant\n%q", got, tt.want)
			}
		})
	}
}

func TestKeepNewNotes(t *testing.T) {
	before := "# Memory\n\n## Notes\n\n- 2026-10-19: old\n"
	current := "# Memory\n\n## Notes\n\n- 2026-10-19: old\n- 2026-10-20: new\n"
	mem := "# Memory\n\n## Prefs\n- tea\n\n## Notes\n\n- 2026-10-19: old\n"
	got := keepNewNotes(mem, before, current)
	if !strings.Contains(got, "- 2026-10-19: old\n- 2026-10-20: new\n") {
		t.Errorf("keepNewNotes = %q", got)
	}
	// A note the consolidation dropped on purpose stays dropped.
	if got := keepNewNotes("# Memory\n", before, before); strings.Contains(got, "old") {
		t.Errorf("a superseded note came back: %q", got)
	}
}

// Each of the store's writes to MEMORY.md is told once the file has it.
func TestMemoryChanged(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	e.set(on)
	r := e.resident()
	sub := bus.Subscribe[MemoryChanged](e.bus, 16)
	defer sub.Close()
	var entry MemoryEntry
	for _, tt := range []struct {
		what string
		do   func() error
		want string // in the file, "" for none of the facts
	}{
		{"a note", func() error { _, err := e.s.Remember("likes tea"); return err }, "likes tea"},
		{"an entry", func() (err error) {
			entry, err = e.s.AddMemory(MemoryEntry{Kind: "personal", Text: "likes milk"})
			return err
		}, "likes milk"},
		{"an edit", func() error {
			_, err := e.s.EditMemory(MemoryEntry{ID: entry.ID, Kind: "personal", Text: "likes coffee"})
			return err
		}, "likes coffee"},
		{"one that is forgotten", func() error { _, err := e.s.ForgetMemory(t.Context(), entry.ID); return err }, "likes tea"},
		{"a consolidation", func() error {
			e.threads.PutItems(r.ID, thread.Item{ID: "u1", Kind: thread.KindUserMessage, Text: "hi", CreatedAt: e.clock()})
			_, err := e.s.Reseed(t.Context())
			return err
		}, "- consolidated"},
		{"a reset", func() error { e.resetEmber(e.reviewReset()); return nil }, ""},
	} {
		for len(sub.C()) > 0 {
			<-sub.C()
		}
		if err := tt.do(); err != nil {
			t.Fatalf("%s: %v", tt.what, err)
		}
		if len(sub.C()) == 0 {
			t.Errorf("%s told nobody", tt.what)
		}
		body := e.s.readFile(memoryFile)
		if tt.want == "" && strings.TrimSpace(body) != strings.TrimSpace(defaultMemory) || !strings.Contains(body, tt.want) {
			t.Errorf("after %s: %q, want %q", tt.what, body, tt.want)
		}
	}
}

func TestRemember(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	line, err := e.s.Remember("  The user   prefers squash merges ")
	if err != nil || line != "- 2026-10-20: The user prefers squash merges" {
		t.Fatalf("Remember = %q, %v", line, err)
	}
	b, err := os.ReadFile(filepath.Join(e.dir, memoryFile))
	if err != nil || !strings.Contains(string(b), "## Notes\n\n"+line+"\n") || !strings.HasPrefix(string(b), "# Memory") {
		t.Errorf("MEMORY.md = %q, %v", b, err)
	}
	// A date in front of the fact is not doubled.
	for _, in := range []string{"2026-10-19: Dana reviews notes-api", "2026-10-19 · Dana reviews notes-api", "- 2026-10-19:Dana reviews notes-api"} {
		if line, err := e.s.Remember(in); err != nil || line != "- 2026-10-20: Dana reviews notes-api" {
			t.Errorf("Remember(%q) = %q, %v", in, line, err)
		}
	}
	for _, bad := range []string{"", "   ", "2026-10-20: ", strings.Repeat("x", maxFact+1)} {
		if _, err := e.s.Remember(bad); !errors.Is(err, ErrInvalidArgument) {
			t.Errorf("Remember(%d bytes) err = %v", len(bad), err)
		}
	}
}
