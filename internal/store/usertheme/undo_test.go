package usertheme

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/db/dbtest"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
	"github.com/alexwaumann/code-foundry/internal/theme"
)

// recolour is f with another canvas: other colours under the same id.
func recolour(f theme.File, canvas string) theme.File {
	f = f.Clone()
	f.Base.Canvas = canvas
	return f
}

// fakeSlots is the settings' slots for a way back: refuse makes SetSlotIf refuse, as the
// settings store does for a slot changed between the check and the write.
type fakeSlots struct {
	slot   map[string]string
	refuse bool
}

func (f *fakeSlots) Slot(scheme string) string { return f.slot[scheme] }

func (f *fakeSlots) SetSlotIf(scheme, want, to string) error {
	if f.refuse || f.slot[scheme] != want {
		return fmt.Errorf("%w: it shows %s", ErrSlotMoved, f.slot[scheme])
	}
	f.slot[scheme] = to
	return nil
}

// The two changes a save makes, each as the save left it, and then moved on in each way it can.
func TestStands(t *testing.T) {
	type world struct {
		s    *Store
		slot string
	}
	// moved: the save moved the dark slot from "before-theme" (a user theme) to "ocean".
	moved := func(t *testing.T) (world, Change) {
		s, _ := newStore(t)
		mustSave(t, s, userFile(t, "before-theme", "Before", ""))
		saved := mustSave(t, s, recolour(userFile(t, "ocean", "Ocean", ""), "#001122"))
		return world{s, "ocean"}, Change{Scheme: theme.SchemeDark, Theme: "ocean", Paint: Paint(saved.File), Previous: "before-theme"}
	}
	// own: the save recoloured "ocean", which the dark slot showed before and after.
	own := func(t *testing.T) (world, Change) {
		s, _ := newStore(t)
		first := mustSave(t, s, userFile(t, "ocean", "Ocean", ""))
		saved := mustSave(t, s, recolour(first.File, "#001122"))
		if saved.PreviousVersion == "" {
			t.Fatal("the save kept no version")
		}
		return world{s, "ocean"}, Change{Scheme: theme.SchemeDark, Theme: "ocean", Paint: Paint(saved.File), Previous: "ocean", Version: saved.PreviousVersion}
	}
	tests := []struct {
		name   string
		change func(*testing.T) (world, Change)
		then   func(*testing.T, *world, Change)
		want   undo.Where
	}{
		{name: "moved: as the save left it", change: moved, want: undo.AsLeft},
		{name: "moved: renamed since, same colours", change: moved, want: undo.AsLeft, then: func(t *testing.T, w *world, _ Change) {
			f, _ := w.s.Snapshot().Get("ocean")
			f.Name = "Ocean Two"
			mustSave(t, w.s, f)
		}},
		{name: "moved: the slot back on the theme before", change: moved, want: undo.AsBefore, then: func(_ *testing.T, w *world, _ Change) { w.slot = "before-theme" }},
		{name: "moved: the slot on a third theme", change: moved, want: undo.Moved, then: func(_ *testing.T, w *world, _ Change) { w.slot = "nord" }},
		{name: "moved: recoloured since", change: moved, want: undo.Moved, then: func(t *testing.T, w *world, _ Change) {
			f, _ := w.s.Snapshot().Get("ocean")
			mustSave(t, w.s, recolour(f, "#334455"))
		}},
		{name: "moved: the saved theme deleted", change: moved, want: undo.Gone, then: func(t *testing.T, w *world, _ Change) { mustDelete(t, w.s, "ocean") }},
		{name: "moved: the theme before deleted", change: moved, want: undo.Gone, then: func(t *testing.T, w *world, _ Change) { mustDelete(t, w.s, "before-theme") }},
		{name: "own: as the save left it", change: own, want: undo.AsLeft},
		{name: "own: the colours before put back", change: own, want: undo.AsBefore, then: func(t *testing.T, w *world, c Change) {
			if _, err := w.s.Restore("ocean", c.Version); err != nil {
				t.Fatal(err)
			}
		}},
		{name: "own: the slot on another theme", change: own, want: undo.Moved, then: func(_ *testing.T, w *world, _ Change) { w.slot = "nord" }},
		{name: "own: recoloured again", change: own, want: undo.Moved, then: func(t *testing.T, w *world, _ Change) {
			f, _ := w.s.Snapshot().Get("ocean")
			mustSave(t, w.s, recolour(f, "#334455"))
		}},
		{name: "own: the version before no longer kept", change: own, want: undo.Gone, then: func(t *testing.T, w *world, c Change) {
			if err := os.Remove(filepath.Join(w.s.historyDir("ocean"), c.Version+Ext)); err != nil {
				t.Fatal(err)
			}
			w.s.Load()
		}},
		{name: "own: deleted", change: own, want: undo.Gone, then: func(t *testing.T, w *world, _ Change) { mustDelete(t, w.s, "ocean") }},
		// A file that is there but does not load (edited by hand, half written) is not gone: a fix
		// brings it back, so the undo stays.
		{name: "moved: the saved theme's file does not load", change: moved, want: undo.Moved, then: func(t *testing.T, w *world, _ Change) { breakFile(t, w.s, "ocean") }},
		{name: "moved: the theme before's file does not load", change: moved, want: undo.Moved, then: func(t *testing.T, w *world, _ Change) { breakFile(t, w.s, "before-theme") }},
		{name: "own: its file does not load", change: own, want: undo.Moved, then: func(t *testing.T, w *world, _ Change) { breakFile(t, w.s, "ocean") }},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			w, c := tt.change(t)
			if tt.then != nil {
				tt.then(t, &w, c)
			}
			got, why := w.s.Snapshot().Stands(c, w.slot)
			if got != tt.want {
				t.Fatalf("Stands = %v (%q), want %v", got, why, tt.want)
			}
			if (got == undo.AsLeft) != (why == "") {
				t.Errorf("why = %q for %v", why, got)
			}
		})
	}
}

func TestPutBack(t *testing.T) {
	t.Run("the slot back on the theme before", func(t *testing.T) {
		s, _ := newStore(t)
		mustSave(t, s, userFile(t, "before-theme", "Before", ""))
		saved := mustSave(t, s, recolour(userFile(t, "ocean", "Ocean", ""), "#001122"))
		c := Change{Scheme: theme.SchemeDark, Theme: "ocean", Paint: Paint(saved.File), Previous: "before-theme"}
		slots := &fakeSlots{slot: map[string]string{theme.SchemeDark: "ocean"}}
		if _, done, err := s.PutBack(c, slots); err != nil || !done {
			t.Fatalf("PutBack = %v, %v", done, err)
		}
		if slots.slot[theme.SchemeDark] != "before-theme" {
			t.Errorf("slot = %s", slots.slot[theme.SchemeDark])
		}
		// Again: as before now, so done with nothing to do.
		if _, done, err := s.PutBack(c, slots); err != nil || done {
			t.Errorf("second PutBack = %v, %v", done, err)
		}
	})
	t.Run("the colours before put back", func(t *testing.T) {
		s, _ := newStore(t)
		first := mustSave(t, s, userFile(t, "ocean", "Ocean", ""))
		saved := mustSave(t, s, recolour(first.File, "#001122"))
		c := Change{Scheme: theme.SchemeDark, Theme: "ocean", Paint: Paint(saved.File), Previous: "ocean", Version: saved.PreviousVersion}
		if _, done, err := s.PutBack(c, &fakeSlots{slot: map[string]string{theme.SchemeDark: "ocean"}}); err != nil || !done {
			t.Fatalf("PutBack = %v, %v", done, err)
		}
		if f, _ := s.Snapshot().Get("ocean"); f.Version() != first.File.Version() {
			t.Errorf("version = %s, want %s", f.Version(), first.File.Version())
		}
	})
	t.Run("refused where it moved on, and left as it is", func(t *testing.T) {
		tests := []struct {
			name   string
			slots  *fakeSlots
			recolr bool
			want   error
		}{
			{name: "the slot on another theme", slots: &fakeSlots{slot: map[string]string{theme.SchemeDark: "nord"}}, want: undo.ErrMoved},
			{name: "the slot changed between the check and the write", slots: &fakeSlots{slot: map[string]string{theme.SchemeDark: "ocean"}, refuse: true}, want: undo.ErrMoved},
			{name: "recoloured since", slots: &fakeSlots{slot: map[string]string{theme.SchemeDark: "ocean"}}, recolr: true, want: undo.ErrMoved},
		}
		for _, tt := range tests {
			t.Run(tt.name, func(t *testing.T) {
				s, _ := newStore(t)
				mustSave(t, s, userFile(t, "before-theme", "Before", ""))
				saved := mustSave(t, s, recolour(userFile(t, "ocean", "Ocean", ""), "#001122"))
				if tt.recolr {
					saved = mustSave(t, s, recolour(saved.File, "#334455"))
				}
				c := Change{Scheme: theme.SchemeDark, Theme: "ocean", Paint: Paint(recolour(saved.File, "#001122")), Previous: "before-theme"}
				before := tt.slots.slot[theme.SchemeDark]
				if _, _, err := s.PutBack(c, tt.slots); !errors.Is(err, tt.want) {
					t.Fatalf("err = %v, want %v", err, tt.want)
				}
				if tt.slots.slot[theme.SchemeDark] != before {
					t.Errorf("slot = %s, want %s", tt.slots.slot[theme.SchemeDark], before)
				}
			})
		}
	})
	t.Run("refused where what it puts back is gone", func(t *testing.T) {
		s, _ := newStore(t)
		mustSave(t, s, userFile(t, "before-theme", "Before", ""))
		saved := mustSave(t, s, recolour(userFile(t, "ocean", "Ocean", ""), "#001122"))
		mustDelete(t, s, "before-theme")
		c := Change{Scheme: theme.SchemeDark, Theme: "ocean", Paint: Paint(saved.File), Previous: "before-theme"}
		if _, _, err := s.PutBack(c, &fakeSlots{slot: map[string]string{theme.SchemeDark: "ocean"}}); !errors.Is(err, ErrNotFound) {
			t.Fatalf("err = %v, want ErrNotFound", err)
		}
	})
}

func TestChangePartRoundTrip(t *testing.T) {
	c := Change{Scheme: theme.SchemeLight, Theme: "dawn", Paint: "p", Previous: "dawn", Version: "v"}
	p, err := c.Part()
	if err != nil {
		t.Fatal(err)
	}
	got, err := ParseChange(p)
	if err != nil || got != c || p.ID != "dawn" {
		t.Fatalf("ParseChange = %+v, %v (id %s)", got, err, p.ID)
	}
	if _, err := ParseChange(undo.Part{ID: "x", Data: []byte(`{"theme":"x"}`)}); err == nil {
		t.Error("a part without its fields reads")
	}
}

func mustSave(t *testing.T, s *Store, f theme.File) Saved {
	t.Helper()
	saved, err := s.Save(f)
	if err != nil {
		t.Fatal(err)
	}
	return saved
}

// breakFile writes half a theme file over id's, as a hand edit or a cut write leaves it.
func breakFile(t *testing.T, s *Store, id string) {
	t.Helper()
	write(t, s.Path(id), `{"id": "`+id+`", "name": `)
	s.Load()
	if _, bad := s.Snapshot().Issue(id); !bad {
		t.Fatalf("%s still loads", id)
	}
}

func mustDelete(t *testing.T, s *Store, id string) {
	t.Helper()
	if _, err := s.Delete(id); err != nil {
		t.Fatal(err)
	}
}

// themeRules are the command's rules for a theme save's undo, with the slot as the settings hold it.
type themeRules struct {
	s    *Store
	slot *string
}

func (r themeRules) Stands(_ context.Context, _ undo.Undo, p undo.Part) (undo.Where, string) {
	c, err := ParseChange(p)
	if err != nil {
		return undo.Moved, err.Error()
	}
	return r.s.Snapshot().Stands(c, *r.slot)
}

func (themeRules) Finish(context.Context, undo.Undo, undo.Part) {}

// A save that moves a slot writes twice: the theme file (the version it replaces kept in the
// history), then the slot. A crash between the two leaves the slot on the theme before, so the
// next start finds the undo's thing as before: the pending undo goes, and the user sees no change.
// The history still has the version the save replaced.
func TestCrashBetweenTheSaveAndTheSlot(t *testing.T) {
	s, _ := newStore(t)
	mustSave(t, s, userFile(t, "before-theme", "Before", ""))
	first := mustSave(t, s, userFile(t, "ocean", "Ocean", ""))
	next := recolour(first.File, "#001122")
	slot := "before-theme"
	m := undo.New(undo.Options{DB: dbtest.Open(t)})
	m.SetRules(themeRules{s, &slot})
	ctx := undo.WithRecorder(t.Context(), m.Recorder(undo.Plan{Command: "theme.save", Principal: undo.ThreadPrincipal("s-1"), Class: undo.Exact, For: -1}))
	part, err := Change{Scheme: theme.SchemeDark, Theme: "ocean", Paint: Paint(next), Previous: "before-theme"}.Part()
	if err != nil {
		t.Fatal(err)
	}
	if err := undo.RecordPending(ctx, part); err != nil {
		t.Fatal(err)
	}
	id := undo.Recorded(ctx)
	saved := mustSave(t, s, next)
	// The crash: the slot is not written, and Happened does not run. The next start:
	m.Settle(t.Context())
	if _, err := m.Get(t.Context(), id, undo.User); !errors.Is(err, undo.ErrNotFound) {
		t.Errorf("the undo after the start: %v, want it gone", err)
	}
	if saved.PreviousVersion == "" || !s.Snapshot().HasVersion("ocean", saved.PreviousVersion) {
		t.Errorf("the history lost the version the save replaced (%q)", saved.PreviousVersion)
	}
}
