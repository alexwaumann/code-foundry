package project

import (
	"context"
	"errors"
	"slices"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/store/undo"
)

func TestAChangeStandsAsItWasLeft(t *testing.T) {
	rename := Change{Project: "p", Field: FieldName, Before: []string{"web"}, After: []string{"site"}}
	includes := Change{Project: "p", Field: FieldIncludeIgnored, Before: nil, After: []string{".env"}}
	tests := []struct {
		name       string
		c          Change
		now        []string
		registered bool
		want       undo.Where
	}{
		{"renamed as it left it", rename, []string{"site"}, true, undo.AsLeft},
		{"renamed back by hand", rename, []string{"web"}, true, undo.AsBefore},
		{"renamed again since", rename, []string{"shop"}, true, undo.Moved},
		{"removed since", rename, []string{"site"}, false, undo.Gone},
		{"patterns as it left them", includes, []string{".env"}, true, undo.AsLeft},
		{"patterns cleared by hand", includes, []string{}, true, undo.AsBefore},
		{"patterns changed since", includes, []string{".env", "tmp/"}, true, undo.Moved},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got, why := tt.c.Stands(tt.now, tt.registered); got != tt.want || (got >= undo.Moved) != (why != "") {
				t.Errorf("Stands = %v %q, want %v, and a reason only where it is not as left or before", got, why, tt.want)
			}
		})
	}
}

// A rename and an edit record their undo in the transaction of their write, and a way back
// writes only while the project still stands as the call left it.
func TestRenameAndEditRecordTheirUndo(t *testing.T) {
	f := newFixture(t)
	h := startHarness(t, "", Options{})
	ctx := context.Background()
	r, err := h.store.Register(ctx, f.project)
	if err != nil {
		t.Fatal(err)
	}
	undos := undo.New(undo.Options{DB: h.db})
	recording := func() (context.Context, *undo.Recorder) {
		rec := undos.Recorder(undo.Plan{Command: "project.rename", Principal: undo.User, Class: undo.Exact, Label: "Renamed"})
		return undo.WithRecorder(ctx, rec), rec
	}
	made := func(rec *undo.Recorder) Change {
		t.Helper()
		u, warning := rec.Made(ctx)
		if u == nil || len(u.Parts) != 1 {
			t.Fatalf("recorded %+v (%s), want one part", u, warning)
		}
		c, err := ParseChange(u.Parts[0])
		if err != nil {
			t.Fatal(err)
		}
		return c
	}

	rctx, rec := recording()
	if _, err := h.store.Rename(rctx, r.ID, "site"); err != nil {
		t.Fatal(err)
	}
	renamed := made(rec)
	if want := (Change{Project: r.ID, Field: FieldName, Before: []string{r.Name}, After: []string{"site"}}); !equalChange(renamed, want) {
		t.Fatalf("recorded %+v, want %+v", renamed, want)
	}
	rctx, rec = recording()
	if _, err := h.store.SetIncludeIgnored(rctx, r.ID, []string{".env"}); err != nil {
		t.Fatal(err)
	}
	edited := made(rec)
	if want := (Change{Project: r.ID, Field: FieldIncludeIgnored, After: []string{".env"}}); !equalChange(edited, want) {
		t.Fatalf("recorded %+v, want %+v", edited, want)
	}

	// Renamed again since: the way back leaves the name as it is.
	if _, err := h.store.Rename(ctx, r.ID, "shop"); err != nil {
		t.Fatal(err)
	}
	if _, err := h.store.Rename(Undoing(ctx, renamed), r.ID, r.Name); !errors.Is(err, undo.ErrMoved) {
		t.Fatalf("a way back of a name changed since: %v, want ErrMoved", err)
	}
	if p, _ := h.store.Snapshot().Project(r.ID); p.Name != "shop" {
		t.Fatalf("the name is %q, want the one given since", p.Name)
	}
	// As the edit left it: the way back puts the patterns back, and records no undo of its own.
	if _, err := h.store.SetIncludeIgnored(Undoing(ctx, edited), r.ID, nil); err != nil {
		t.Fatal(err)
	}
	if p, _ := h.store.Snapshot().Project(r.ID); len(p.IncludeIgnored) != 0 {
		t.Fatalf("the patterns are %v, want none as before", p.IncludeIgnored)
	}
	// A way back of the name is no way back of the patterns.
	if _, err := h.store.SetIncludeIgnored(Undoing(ctx, renamed), r.ID, nil); !errors.Is(err, undo.ErrMoved) {
		t.Fatalf("a name's way back on the patterns: %v, want ErrMoved", err)
	}
	if list, _ := undos.List(ctx, undo.User); len(list) != 2 {
		t.Errorf("%d undos, want the rename's and the edit's alone", len(list))
	}
}

func equalChange(a, b Change) bool {
	return a.Project == b.Project && a.Field == b.Field && slices.Equal(a.Before, b.Before) && slices.Equal(a.After, b.After)
}
