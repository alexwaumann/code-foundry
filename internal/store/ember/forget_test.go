package ember

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/store/undo"
)

// forgetUndoable forgets id as a call with an undo does, and returns the undo's one part.
func (e *env) forgetUndoable(t *testing.T, id string) undo.Part {
	t.Helper()
	m := undo.New(undo.Options{DB: e.opts.DB})
	r := m.Recorder(undo.Plan{Command: "ember.memory.remove", Principal: undo.User, Class: undo.Exact, Label: "Forgot a memory"})
	ctx := undo.WithRecorder(t.Context(), r)
	if _, err := e.s.ForgetMemory(ctx, id); err != nil {
		t.Fatal(err)
	}
	u, warning := r.Made(ctx)
	if u == nil || warning != "" || len(u.Parts) != 1 {
		t.Fatalf("undo %+v, %q", u, warning)
	}
	return u.Parts[0]
}

func (e *env) memoryFile(t *testing.T) string {
	t.Helper()
	b, err := os.ReadFile(filepath.Join(e.dir, memoryFile))
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

// logs are the names of the consolidation logs in dir, under Ember's home.
func (e *env) logs(t *testing.T, dir string) []string {
	t.Helper()
	entries, err := os.ReadDir(filepath.Join(e.dir, dir))
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		t.Fatal(err)
	}
	var names []string
	for _, f := range entries {
		names = append(names, f.Name())
	}
	return names
}

// memories saves three lines and a note, in that order.
func (e *env) memories(t *testing.T) []MemoryEntry {
	t.Helper()
	for _, text := range []string{"Staging runs on violet", "Reviews go to the second desk", "Ship on Thursdays"} {
		if _, err := e.s.AddMemory(MemoryEntry{Kind: "project", Text: text, Source: "Added by you"}); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := e.s.Remember("Orbit seven is retired"); err != nil {
		t.Fatal(err)
	}
	return entries(t, e.s)
}

// The undo of a forget puts MEMORY.md back as it was, byte for byte: the line with its id and
// date, where it was, and the screening without what the forget added. The consolidation logs it
// cleared come back too.
func TestForgetUndoPutsTheLineBack(t *testing.T) {
	for _, at := range []int{0, 1, 3} { // first, between, the note at the end
		e := newEnv(t)
		all := e.memories(t)
		e.s.keepConsolidation("20261020T150000Z-input.md", all[at].Text)
		before := e.memoryFile(t)

		p := e.forgetUndoable(t, all[at].ID)
		if p.ID != all[at].ID {
			t.Errorf("part %s, want the row's id", p.ID)
		}
		f, _ := parseForgotten(p)
		if len(e.logs(t, consolDir)) != 0 || len(e.logs(t, filepath.Join(heldDir, f.Held))) != 1 {
			t.Fatalf("logs %v, held %v", e.logs(t, consolDir), e.logs(t, filepath.Join(heldDir, f.Held)))
		}
		if w, why := e.s.ForgetStands(p); w != undo.AsLeft {
			t.Fatalf("stands %v %s", w, why)
		}
		back, err := e.s.RestoreMemory(p)
		if err != nil || back != all[at] {
			t.Fatalf("restored %+v, %v; want %+v", back, err, all[at])
		}
		if got := e.memoryFile(t); got != before {
			t.Errorf("forgot row %d: MEMORY.md is\n%s\nwant\n%s", at, got, before)
		}
		if !slices.Equal(entries(t, e.s), all) {
			t.Errorf("entries %+v", entries(t, e.s))
		}
		if got := e.logs(t, consolDir); len(got) != 1 || len(e.logs(t, heldDir)) != 0 {
			t.Errorf("logs %v, held %v after the undo", got, e.logs(t, heldDir))
		}
	}
}

// What an earlier forget screens stays screened: the undo takes out only what its own forget
// added.
func TestForgetUndoTakesOutOnlyItsOwnScreening(t *testing.T) {
	e := newEnv(t)
	all := e.memories(t)
	if _, err := e.s.ForgetMemory(t.Context(), all[0].ID); err != nil {
		t.Fatal(err)
	}
	doc, _ := e.s.readMemory()
	earlier := doc.corrections
	p := e.forgetUndoable(t, all[1].ID)
	if _, err := e.s.RestoreMemory(p); err != nil {
		t.Fatal(err)
	}
	doc, _ = e.s.readMemory()
	if doc.corrections.encode("") != earlier.encode("") {
		t.Errorf("screening %+v, want the earlier forget's %+v", doc.corrections.Hashes, earlier.Hashes)
	}
	if !doc.corrections.matches(all[0].Text) || doc.corrections.matches(all[1].Text) {
		t.Error("the undo screens the wrong line")
	}
}

// The undo puts the line back only while it stands as the forget left it.
func TestForgetStands(t *testing.T) {
	tests := []struct {
		name   string
		since  func(t *testing.T, e *env, p undo.Part)
		want   undo.Where
		reason string
	}{
		{"as left", func(*testing.T, *env, undo.Part) {}, undo.AsLeft, ""},
		{"back already", func(t *testing.T, e *env, p undo.Part) {
			if _, err := e.s.RestoreMemory(p); err != nil {
				t.Fatal(err)
			}
		}, undo.AsBefore, "back already"},
		{"back, then changed", func(t *testing.T, e *env, p undo.Part) {
			if _, err := e.s.RestoreMemory(p); err != nil {
				t.Fatal(err)
			}
			if _, err := e.s.EditMemory(MemoryEntry{ID: p.ID, Kind: "project", Text: "Reviews go to anyone"}); err != nil {
				t.Fatal(err)
			}
		}, undo.Moved, "changed"},
		{"memory reset", func(t *testing.T, e *env, _ undo.Part) {
			doc, _ := e.s.readMemory()
			if err := e.s.writeMemory(doc.raw, false); err != nil { // without the screening
				t.Fatal(err)
			}
		}, undo.Moved, "screens"},
		{"memory does not read", func(t *testing.T, e *env, _ undo.Part) {
			if err := os.WriteFile(filepath.Join(e.dir, memoryFile), []byte("- <!-- ember-memory {} --> broken\n"), 0o600); err != nil {
				t.Fatal(err)
			}
		}, undo.Moved, "does not read"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			e := newEnv(t)
			all := e.memories(t)
			p := e.forgetUndoable(t, all[1].ID)
			tt.since(t, e, p)
			w, why := e.s.ForgetStands(p)
			if w != tt.want || !strings.Contains(why, tt.reason) {
				t.Fatalf("stands %v %q, want %v %q", w, why, tt.want, tt.reason)
			}
			if strings.Contains(strings.ToLower(why), "desk") {
				t.Errorf("the reason %q has a word of the line", why)
			}
			if tt.want == undo.AsLeft {
				return
			}
			file := e.memoryFile(t)
			if _, err := e.s.RestoreMemory(p); !errors.Is(err, undo.ErrMoved) {
				t.Errorf("restore: %v, want ErrMoved", err)
			}
			if e.memoryFile(t) != file {
				t.Error("a refused restore wrote MEMORY.md")
			}
		})
	}
}

// Once the undo ended unused, the logs it held go; a second finish finds nothing to do.
func TestFinishForgetDeletesWhatItHeld(t *testing.T) {
	e := newEnv(t)
	all := e.memories(t)
	e.s.keepConsolidation("20261020T150000Z-output.md", all[2].Text)
	p := e.forgetUndoable(t, all[2].ID)
	e.s.FinishForget(p)
	e.s.FinishForget(p)
	if held, logs := e.logs(t, heldDir), e.logs(t, consolDir); len(held) != 0 || len(logs) != 0 {
		t.Errorf("held %v, logs %v", held, logs)
	}
}

// A forget that records no undo deletes the logs at once and holds nothing.
func TestForgetWithoutUndoHoldsNothing(t *testing.T) {
	e := newEnv(t)
	all := e.memories(t)
	e.s.keepConsolidation("20261020T150000Z-input.md", all[2].Text)
	if _, err := e.s.ForgetMemory(t.Context(), all[2].ID); err != nil {
		t.Fatal(err)
	}
	if held, logs := e.logs(t, heldDir), e.logs(t, consolDir); len(held) != 0 || len(logs) != 0 {
		t.Errorf("held %v, logs %v", held, logs)
	}
}

// A forget whose MEMORY.md cannot be written changes nothing: the logs go back, and its undo
// goes with it.
func TestForgetThatCannotWriteLeavesNoUndo(t *testing.T) {
	e := newEnv(t)
	all := e.memories(t)
	e.s.keepConsolidation("20261020T150000Z-input.md", all[1].Text)
	before := e.memoryFile(t)
	if err := os.MkdirAll(filepath.Join(e.dir, heldDir), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(e.dir, 0o500); err != nil { // no new file beside MEMORY.md
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(e.dir, 0o700) })

	m := undo.New(undo.Options{DB: e.opts.DB})
	r := m.Recorder(undo.Plan{Command: "ember.memory.remove", Principal: undo.User, Class: undo.Exact, Label: "Forgot a memory"})
	ctx := undo.WithRecorder(context.Background(), r)
	if _, err := e.s.ForgetMemory(ctx, all[1].ID); err == nil {
		t.Fatal("the forget wrote")
	}
	if u, _ := r.Made(ctx); u != nil {
		t.Errorf("an undo %+v of nothing", u)
	}
	var n int
	if err := e.opts.DB.QueryRow(`SELECT count(*) FROM undos`).Scan(&n); err != nil || n != 0 {
		t.Errorf("%d undos, %v", n, err)
	}
	if e.memoryFile(t) != before || len(e.logs(t, consolDir)) != 1 || len(e.logs(t, heldDir)) != 0 {
		t.Errorf("logs %v, held %v", e.logs(t, consolDir), e.logs(t, heldDir))
	}
}

func (s *Store) readMemory() (memoryDoc, error) {
	s.memMu.Lock()
	defer s.memMu.Unlock()
	return s.readMemoryLocked()
}
