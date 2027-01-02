package ember

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

func entries(t *testing.T, s *Store) []MemoryEntry {
	t.Helper()
	got, err := s.MemoryEntries()
	if err != nil {
		t.Fatal(err)
	}
	return got
}

func TestPrivateMemory(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	if got := entries(t, e.s); got == nil || len(got) != 0 {
		t.Fatalf("new memory = %#v", got)
	}
	if _, err := os.Stat(e.dir); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("listing made a home")
	}
	var saved []MemoryEntry
	for _, kind := range MemoryKinds {
		v, err := e.s.AddMemory(MemoryEntry{Kind: kind, Text: "  Keep\nthis  ", Project: " App ", Source: "A quote --> with <markup>"})
		if err != nil || v.ID == "" || v.Kind != kind || v.Text != "Keep this" || v.Project != "App" || v.Date != "2026-10-20" {
			t.Fatalf("added %+v, %v", v, err)
		}
		saved = append(saved, v)
	}
	if got := entries(t, e.s); !slices.Equal(got, saved) {
		t.Fatalf("entries = %+v, want %+v", got, saved)
	}
	if info, err := os.Stat(filepath.Join(e.dir, memoryFile)); err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("memory permissions = %v, %v", info, err)
	}
	edited, err := e.s.EditMemory(MemoryEntry{ID: saved[2].ID, Kind: "project", Text: "Change me", Source: "different", Date: "different"})
	if err != nil || edited.ID != saved[2].ID || edited.Source != saved[2].Source || edited.Date != saved[2].Date || edited.Project != "" {
		t.Fatalf("edited %+v, %v", edited, err)
	}
	forgotten, err := e.s.ForgetMemory(t.Context(), saved[1].ID)
	if err != nil || forgotten != saved[1] {
		t.Fatalf("forgot %+v, %v", forgotten, err)
	}
	if _, err := e.s.ForgetMemory(t.Context(), saved[1].ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("second delete: %v", err)
	}
	again, err := New(t.Context(), e.opts)
	if err != nil {
		t.Fatal(err)
	}
	defer again.Close()
	if got := entries(t, again); !slices.Equal(got, []MemoryEntry{saved[0], edited, saved[3]}) {
		t.Fatalf("reopened = %+v", got)
	}
}

func TestLegacyMemory(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	e.set(on)
	const raw = "# Memory\r\nFree prose.\r\n\r\n## Preferences\r\n* Short messages\r\n  except reviews\r\n\r\n## Projects\r\n- Use Go\r\n\r\n## Notes\r\n- 2025-09-01: Old note\r\n"
	path := filepath.Join(e.dir, memoryFile)
	if err := os.WriteFile(path, []byte(raw), 0o600); err != nil {
		t.Fatal(err)
	}
	rows := entries(t, e.s)
	if len(rows) != 3 || rows[0].Kind != "personal" || rows[0].Text != "Short messages except reviews" ||
		rows[1].Kind != "project" || rows[1].Date != "" || rows[2].Date != "2025-09-01" || rows[2].Text != "Old note" || rows[2].Source != "MEMORY.md · Notes" {
		t.Fatalf("original entries %+v", rows)
	}
	if b, err := os.ReadFile(path); err != nil || string(b) != raw {
		t.Fatalf("list rewrote the file: %q, %v", b, err)
	}
	if _, err := e.s.ForgetMemory(t.Context(), rows[0].ID); err != nil {
		t.Fatal(err)
	}
	b, _ := os.ReadFile(path)
	doc, err := parseMemory(string(b))
	if err != nil || doc.raw != strings.Replace(raw, "* Short messages\r\n  except reviews\r\n", "", 1) {
		t.Fatalf("unrelated Markdown changed: %q", b)
	}
	edited, err := e.s.EditMemory(MemoryEntry{ID: rows[2].ID, Kind: "working", Text: "New note"})
	if err != nil || edited.Date != rows[2].Date || edited.Source != rows[2].Source {
		t.Fatalf("edit = %+v, %v", edited, err)
	}
	if got := entries(t, e.s); !slices.Equal(got, []MemoryEntry{rows[1], edited}) {
		t.Fatalf("after changes = %+v", got)
	}
	if _, err := e.s.ForgetMemory(t.Context(), rows[2].ID); !errors.Is(err, ErrNotFound) {
		t.Errorf("stale id: %v", err)
	}
	for range 2 {
		if _, err := e.s.Remember("Duplicate"); err != nil {
			t.Fatal(err)
		}
	}
	dups := entries(t, e.s)[2:]
	if len(dups) != 2 || dups[0].Text != "Duplicate" || dups[0].ID == dups[1].ID {
		t.Fatalf("duplicates = %+v", dups)
	}
	if _, err := e.s.ForgetMemory(t.Context(), dups[0].ID); err != nil || len(entries(t, e.s)) != 3 {
		t.Fatalf("forget only one duplicate: %v", err)
	}
	if _, err := e.s.ForgetMemory(t.Context(), dups[0].ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("a stale id could delete the remaining copy: %v", err)
	}

	sd, err := e.s.buildSeed(t.Context(), e.resident().ID)
	if err != nil || !strings.Contains(sd.prefix, "New note") {
		t.Fatalf("initial seed: %q, %v", sd.prefix, err)
	}
	if _, err := e.s.ForgetMemory(t.Context(), edited.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := e.s.AddMemory(MemoryEntry{Kind: "personal", Text: "Just added"}); err != nil {
		t.Fatal(err)
	}
	fresh := e.s.RefreshSeed(sd.prefix)
	if strings.Contains(fresh, "New note") || !strings.Contains(fresh, "Just added") || !strings.Contains(fresh, "## Projects") {
		t.Fatalf("refreshed seed: %q", fresh)
	}
	if got := e.s.RefreshSeed("custom"); got != "custom" {
		t.Errorf("custom prefix changed: %q", got)
	}
}

func TestInvalidMemory(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	for _, bad := range []MemoryEntry{
		{Kind: "global", Text: "x"}, {Kind: "working", Text: "\n "}, {Kind: "personal", Text: "a\x00b"},
		{Kind: "working", Text: strings.Repeat("ü", 2001)}, {Kind: "project", Text: "x", Project: strings.Repeat("p", 251)},
		{Kind: "historical", Text: "x", Source: strings.Repeat("s", 1001)},
	} {
		if _, err := e.s.AddMemory(bad); !errors.Is(err, ErrInvalidArgument) {
			t.Errorf("invalid entry error = %v", err)
		}
	}
	if _, err := e.s.EditMemory(MemoryEntry{}); !errors.Is(err, ErrInvalidArgument) {
		t.Errorf("edit with no id: %v", err)
	}
	if _, err := e.s.ForgetMemory(t.Context(), ""); !errors.Is(err, ErrInvalidArgument) {
		t.Errorf("forget with no id: %v", err)
	}
	if err := os.MkdirAll(e.dir, 0o700); err != nil {
		t.Fatal(err)
	}
	const damaged = "# Memory\n" + entryMarker + "bad metadata --> keep this\n"
	path := filepath.Join(e.dir, memoryFile)
	if err := os.WriteFile(path, []byte(damaged), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := e.s.AddMemory(MemoryEntry{Kind: "working", Text: "x"}); !errors.Is(err, ErrFailedPrecondition) {
		t.Errorf("overwrote malformed data: %v", err)
	}
	if b, _ := os.ReadFile(path); string(b) != damaged {
		t.Errorf("damaged file changed: %q", b)
	}
	if _, err := ValidMemory(damaged); err == nil {
		t.Error("model output can forge a saved entry")
	}
}

func TestSavedMemoryBudget(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	e.set(on)
	if err := os.WriteFile(filepath.Join(e.dir, memoryFile), []byte("# Memory\n"+strings.Repeat("x", maxMemory)), 0o600); err != nil {
		t.Fatal(err)
	}
	for i := range 9 {
		_, err := e.s.AddMemory(MemoryEntry{Kind: "working", Text: strings.Repeat("w", 3980) + "saved fact"})
		if i < 8 && err != nil || i == 8 && !errors.Is(err, ErrFailedPrecondition) {
			t.Fatalf("entry %d: %v", i, err)
		}
	}
	memory := e.s.readFile(memoryFile)
	big := strings.Repeat("b", maxPrefix)
	got := Prefix(memory, big, big, big[:RecentBudget(memory, big, big)])
	if strings.Count(got, "saved fact\n") != 8 || len(got) > maxPrefix {
		t.Fatalf("saved facts %d, seed bytes %d", strings.Count(got, "saved fact\n"), len(got))
	}
}

// Pause the runner at the exact point a concurrent change can invalidate its input.
// New facts merge in. An edit or deletion must win even over a paraphrase elsewhere.
func TestMemoryDuringConsolidation(t *testing.T) {
	for _, op := range []string{"add", "edit", "forget"} {
		t.Run(op, func(t *testing.T) {
			t.Parallel()
			started, release := make(chan string, 1), make(chan struct{})
			e := newEnv(t, func(e *env) {
				e.opts.Consolidate = func(ctx context.Context, _, input string) (string, error) {
					started <- input
					select {
					case <-release:
						return "# Memory\n## Summary\n- rewritten fact\n", nil
					case <-ctx.Done():
						return "", ctx.Err()
					}
				}
			})
			e.set(on)
			r := e.resident()
			e.threads.PutItems(r.ID, thread.Item{ID: "u1", Kind: thread.KindUserMessage, Text: "Hello", CreatedAt: e.clock()})
			if _, err := e.s.Remember("obsolete fact"); err != nil {
				t.Fatal(err)
			}
			old := entries(t, e.s)[0]
			saved, err := e.s.AddMemory(MemoryEntry{Kind: "project", Project: "Foundry", Text: "managed fact", Source: "quote"})
			if err != nil {
				t.Fatal(err)
			}
			done := make(chan error, 1)
			go func() {
				_, err := e.s.Reseed(t.Context())
				done <- err
			}()
			select {
			case input := <-started:
				if !strings.Contains(input, "obsolete fact") || strings.Contains(input, "managed fact") || strings.Contains(input, saved.ID) {
					t.Fatalf("wrong consolidation input: %q", input)
				}
			case err := <-done:
				t.Fatalf("runner never started: %v", err)
			}
			switch op {
			case "add":
				if _, err = e.s.Remember("late note"); err == nil {
					_, err = e.s.AddMemory(MemoryEntry{Kind: "personal", Text: "late fact"})
				}
			case "edit":
				_, err = e.s.EditMemory(MemoryEntry{ID: old.ID, Kind: "working", Text: "corrected fact"})
			case "forget":
				_, err = e.s.ForgetMemory(t.Context(), old.ID)
			}
			close(release)
			if err != nil {
				t.Fatal(err)
			}
			if err := <-done; err != nil {
				t.Fatal(err)
			}
			seed := e.resident().SeedPrefix
			if !slices.Contains(entries(t, e.s), saved) || !strings.Contains(seed, "[project · Foundry · 2026-10-20] managed fact") ||
				strings.Contains(seed, saved.ID) || strings.Contains(seed, "quote") || strings.Contains(seed, "obsolete fact") {
				t.Fatalf("wrong private memory in seed: %q", seed)
			}
			st := e.s.Snapshot().Status
			if op == "add" {
				if st.LastConsolidationError != "" || !strings.Contains(seed, "rewritten fact") || !strings.Contains(seed, "late note") || !strings.Contains(seed, "late fact") {
					t.Fatalf("consolidation lost additions: %+v, %q", st, seed)
				}
			} else if st.LastConsolidationError == "" || !st.LastConsolidatedAt.IsZero() || strings.Contains(seed, "rewritten fact") || strings.Contains(seed, "corrected fact") != (op == "edit") {
				t.Fatalf("stale consolidation: %+v, %q", st, seed)
			}
		})
	}
}
