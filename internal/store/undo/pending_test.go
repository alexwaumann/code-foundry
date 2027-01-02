package undo_test

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/store/undo"
)

// pending writes an undo before its act, as a store whose act is on disk does: the context of
// the call, and its recorder.
func (f fixture) pending(t *testing.T, p undo.Plan, parts ...undo.Part) (context.Context, *undo.Recorder) {
	t.Helper()
	r := f.m.Recorder(p)
	ctx := undo.WithRecorder(context.Background(), r)
	if err := undo.RecordPending(ctx, parts...); err != nil {
		t.Fatal(err)
	}
	return ctx, r
}

// stored is the undo's row as it is on disk: its state and its parts, "" for no row.
func (f fixture) stored(t *testing.T, id string) (state, parts string) {
	t.Helper()
	rows, err := f.db.Query(`SELECT state, parts FROM undos WHERE id = ?`, id)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	if rows.Next() {
		if err := rows.Scan(&state, &parts); err != nil {
			t.Fatal(err)
		}
	}
	return state, parts
}

// only is the one undo in the table, as an act that wrote one left it.
func (f fixture) only(t *testing.T) string {
	t.Helper()
	var id string
	if err := f.db.QueryRow(`SELECT id FROM undos`).Scan(&id); err != nil {
		t.Fatal(err)
	}
	return id
}

func ids(parts []undo.Part) string {
	var out []string
	for _, p := range parts {
		out = append(out, p.ID)
	}
	return strings.Join(out, " ")
}

func TestPendingIsLiveOnceItsActEnded(t *testing.T) {
	f := newFixture(t)
	ctx, r := f.pending(t, plan(undo.User, "Moved to the Trash"), part("a"), part("b"), part("c"))
	id := f.only(t)

	// Before its act ended it is nobody's to see or take.
	if list, _ := f.m.List(ctx, undo.User); len(list) != 0 {
		t.Errorf("listed while pending: %+v", list)
	}
	if _, err := f.m.Take(ctx, id, undo.User); !errors.Is(err, undo.ErrNotFound) {
		t.Errorf("taken while pending: %v", err)
	}
	if u, _ := r.Made(ctx); u != nil {
		t.Errorf("made while pending: %+v", u)
	}

	// The act took a minute, and ended halfway: b did not happen.
	f.clock.add(time.Minute)
	undo.Happened(ctx, part("a"), part("c"))
	u, warning := r.Made(ctx)
	if u == nil || warning != "" || u.State != undo.Live || ids(u.Parts) != "a c" {
		t.Fatalf("made %+v %q, want live with a and c", u, warning)
	}
	if want := f.clock.Now().Add(undo.For); !u.ExpiresAt.Equal(want) {
		t.Errorf("expires %v, want %v: its time runs from when it is live", u.ExpiresAt, want)
	}
	if err := undo.RecordPending(ctx, part("d")); err == nil {
		t.Error("a second record in one call was not refused")
	}
}

func TestPendingWhoseActDidNotHappenGoes(t *testing.T) {
	f := newFixture(t)
	ctx, r := f.pending(t, plan(undo.User, "nothing"), part("a"))
	id := f.only(t)
	undo.Happened(ctx)
	if state, _ := f.stored(t, id); state != "" {
		t.Errorf("state %q, want no row", state)
	}
	if u, warning := r.Made(ctx); u != nil || warning != "" {
		t.Errorf("made %+v %q", u, warning)
	}
}

func TestPendingCountsNotTowardsTheBound(t *testing.T) {
	f := newFixture(t)
	for i := range undo.MaxLive {
		f.record(t, plan(undo.User, fmt.Sprint("u", i)), part("p"))
		f.clock.add(time.Millisecond)
	}
	ctx, r := f.pending(t, plan(undo.User, "pending"), part("p"))
	if len(f.rules.finished) != 0 {
		t.Fatalf("a pending undo pushed one out: %v", f.rules.finished)
	}
	undo.Happened(ctx, part("p"))
	if u, _ := r.Made(ctx); u == nil {
		t.Fatal("not made")
	}
	if got := strings.Join(f.rules.finished, " "); got != "u0/p" {
		t.Errorf("finished %q, want the oldest once it is live", got)
	}
}

func TestPendingThatCannotBeMadeLive(t *testing.T) {
	f := newFixture(t)
	ctx, r := f.pending(t, plan(undo.User, "stuck"), part("a"))
	id := f.only(t)
	// The database refuses the write that makes it live, after the act.
	if _, err := f.db.Exec(`CREATE TRIGGER refuse BEFORE UPDATE ON undos BEGIN SELECT RAISE(FAIL, 'disk full'); END`); err != nil {
		t.Fatal(err)
	}
	undo.Happened(ctx, part("a")) // the act stands: the call goes on
	if u, warning := r.Made(ctx); u != nil || warning == "" {
		t.Errorf("made %+v %q, want no undo offered, with a warning", u, warning)
	}
	if state, _ := f.stored(t, id); state != string(undo.Pending) {
		t.Errorf("state %q, want pending for the next start", state)
	}
	// The next start finds its act done.
	if _, err := f.db.Exec(`DROP TRIGGER refuse`); err != nil {
		t.Fatal(err)
	}
	f.m.Settle(ctx)
	if u, err := f.m.Get(ctx, id, undo.User); err != nil || ids(u.Parts) != "a" {
		t.Errorf("after the start: %+v %v, want live", u, err)
	}
}

// A crash at each point between two writes of a pending undo: the next start sees what the
// act left, and the undo's time is what it was.
func TestPendingAfterACrash(t *testing.T) {
	for name, tc := range map[string]struct {
		where undo.Where
		live  bool
	}{
		"before its act":                 {undo.AsBefore, false},
		"after its act, before Happened": {undo.AsLeft, true},
	} {
		t.Run(name, func(t *testing.T) {
			f := newFixture(t)
			ctx, _ := f.pending(t, plan(undo.User, "crash"), part("a"))
			id := f.only(t)
			written := f.clock.Now().Add(undo.For)
			f.rules.set("a", tc.where)
			f.clock.add(time.Minute) // the restart
			f.m.Settle(ctx)
			u, err := f.m.Get(ctx, id, undo.User)
			switch {
			case tc.live && (err != nil || ids(u.Parts) != "a"):
				t.Errorf("%+v %v, want live", u, err)
			case tc.live && !u.ExpiresAt.Equal(written):
				t.Errorf("expires %v, want %v: a crash gives no more time", u.ExpiresAt, written)
			case !tc.live && !errors.Is(err, undo.ErrNotFound):
				t.Errorf("%v, want it gone", err)
			}
		})
	}
}

// An undo that ended keeps its row for a day, for a late press, but not its parts: they hold
// what the user wanted gone. Finish is done first.
func TestEndedUndosLoseTheirParts(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	used := f.record(t, plan(undo.User, "used"), part("a"))
	if _, err := f.m.Take(ctx, used.ID, undo.User); err != nil {
		t.Fatal(err)
	}
	// Nothing was done: it is live again, with its parts.
	if err := f.m.End(ctx, used.ID, used.Parts); err != nil {
		t.Fatal(err)
	}
	if _, parts := f.stored(t, used.ID); !strings.Contains(parts, `"a"`) {
		t.Errorf("live again with parts %s", parts)
	}
	if _, err := f.m.Take(ctx, used.ID, undo.User); err != nil {
		t.Fatal(err)
	}
	f.rules.set("a", undo.AsBefore) // put back
	if err := f.m.End(ctx, used.ID, nil); err != nil {
		t.Fatal(err)
	}

	f.clock.add(time.Minute)
	expired := f.record(t, plan(undo.User, "expired"), part("b"))
	f.clock.add(undo.For)
	f.m.Sweep(ctx)

	var pushed *undo.Undo
	for i := range undo.MaxLive + 1 {
		u := f.record(t, plan(undo.User, fmt.Sprint("n", i)), part("c"))
		if i == 0 {
			pushed = u
		}
		f.clock.add(time.Millisecond)
	}

	for name, u := range map[string]*undo.Undo{"used": used, "expired": expired, "pushed out": pushed} {
		state, parts := f.stored(t, u.ID)
		if state == "" || parts != "[]" {
			t.Errorf("%s: state %q, parts %s, want the row without its parts", name, state, parts)
		}
	}
	if got := strings.Join(f.rules.finished, " "); got != "expired/b n0/c" {
		t.Errorf("finished %q, before the parts went", got)
	}
	if _, err := f.m.Get(ctx, used.ID, undo.User); !errors.Is(err, undo.ErrUsed) {
		t.Errorf("a late press on the used one: %v, want ErrUsed", err)
	}
	var out *undo.ExpiredError
	if _, err := f.m.Get(ctx, expired.ID, undo.User); !errors.As(err, &out) || !out.At.Equal(expired.ExpiresAt) {
		t.Errorf("a late press on the expired one: %v, want ErrExpired at %v", err, expired.ExpiresAt)
	}
}

// A crash between an end's state and its Finish, or between its Finish and the erase of its
// parts: the row is expired or used with its parts either way, so the next start finishes it
// (Finish runs again in the second case, which is why it must be safe to) and erases them.
func TestSettleFinishesAnExpiryThatACrashCut(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	expired := f.record(t, plan(undo.User, "cut"), part("held"), part("moved"))
	used := f.record(t, plan(undo.User, "old"), part("x"))
	f.rules.set("moved", undo.Moved)
	at := f.clock.Now().UnixMilli()
	if _, err := f.db.Exec(`UPDATE undos SET state = 'expired', ended_at = ? WHERE id = ?`, at, expired.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := f.db.Exec(`UPDATE undos SET state = 'used', ended_at = ? WHERE id = ?`, at, used.ID); err != nil {
		t.Fatal(err)
	}
	f.m.Settle(ctx)
	if got := strings.Join(f.rules.finished, " "); got != "cut/held old/x" {
		t.Errorf("finished %q, want what still stands as the change left it", got)
	}
	for _, id := range []string{expired.ID, used.ID} {
		if _, parts := f.stored(t, id); parts != "[]" {
			t.Errorf("%s keeps parts %s", id, parts)
		}
	}
	f.m.Settle(ctx)
	if len(f.rules.finished) != 2 {
		t.Errorf("finished again at the next start: %v", f.rules.finished)
	}
}

// A used undo finishes, as one that ran out does, what it held for the parts it did not put back
// and that still stand as the change left them: refused for good, or kept for another press
// until its time ran out while it ran. What it put back stands as before, and what changed
// since is left alone.
func TestUsedUndoFinishesWhatItDidNotPutBack(t *testing.T) {
	tests := []struct {
		name     string
		ranOut   bool
		left     []string // kept for another press
		finished string
	}{
		{"refused for good", false, nil, "run/refused"},
		{"kept and ran out meanwhile", true, []string{"kept"}, "run/refused run/kept"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			f := newFixture(t)
			ctx := context.Background()
			u := f.record(t, plan(undo.User, "run"), part("back"), part("refused"), part("kept"), part("changed"))
			if _, err := f.m.Take(ctx, u.ID, undo.User); err != nil {
				t.Fatal(err)
			}
			f.rules.set("back", undo.AsBefore)
			f.rules.set("changed", undo.Moved)
			if !tt.ranOut {
				f.rules.set("kept", undo.AsBefore) // nothing kept: it went back too
			}
			var left []undo.Part
			for _, id := range tt.left {
				left = append(left, part(id))
			}
			if tt.ranOut {
				f.clock.add(undo.For)
			}
			if err := f.m.End(ctx, u.ID, left); err != nil {
				t.Fatal(err)
			}
			if got := strings.Join(f.rules.finished, " "); got != tt.finished {
				t.Errorf("finished %q, want %q", got, tt.finished)
			}
			if state, parts := f.stored(t, u.ID); state != string(undo.Used) || parts != "[]" {
				t.Errorf("state %s, parts %s", state, parts)
			}
		})
	}
}

// A crash between an undo's end as used and its Finish: the next start finishes what it did not
// put back, once.
func TestSettleFinishesAUseThatACrashCut(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	u := f.record(t, plan(undo.User, "cut"), part("back"), part("refused"))
	if _, err := f.m.Take(ctx, u.ID, undo.User); err != nil {
		t.Fatal(err)
	}
	// As End writes it, and then the crash: before its Finish.
	if _, err := f.db.Exec(`UPDATE undos SET state = 'used', ended_at = ? WHERE id = ?`, f.clock.Now().UnixMilli(), u.ID); err != nil {
		t.Fatal(err)
	}
	f.rules.set("back", undo.AsBefore)
	f.m.Settle(ctx)
	f.m.Settle(ctx)
	if got := strings.Join(f.rules.finished, " "); got != "cut/refused" {
		t.Errorf("finished %q, want the refused part once", got)
	}
	if _, parts := f.stored(t, u.ID); parts != "[]" {
		t.Errorf("parts %s after the start", parts)
	}
}

// A caller that went away during the act, such as a closed terminal: the act happened, so its
// undo is made live all the same, and counts.
func TestPendingWhoseCallerWentIsLive(t *testing.T) {
	f := newFixture(t)
	ctx, cancel := context.WithCancel(context.Background())
	r := f.m.Recorder(plan(undo.User, "gone"))
	ctx = undo.WithRecorder(ctx, r)
	if err := undo.RecordPending(ctx, part("a")); err != nil {
		t.Fatal(err)
	}
	cancel() // between the act and Happened
	undo.Happened(ctx, part("a"))
	u, warning := r.Made(ctx)
	if u == nil || warning != "" || u.State != undo.Live {
		t.Fatalf("made %+v %q, want it live", u, warning)
	}
	if state, _ := f.stored(t, u.ID); state != string(undo.Live) {
		t.Errorf("stored %s", state)
	}
}

// A way back whose caller went: its end is written, and what it did not put back finished.
func TestEndWhoseCallerWent(t *testing.T) {
	f := newFixture(t)
	u := f.record(t, plan(undo.User, "gone"), part("refused"))
	ctx, cancel := context.WithCancel(context.Background())
	if _, err := f.m.Take(ctx, u.ID, undo.User); err != nil {
		t.Fatal(err)
	}
	cancel()
	if err := f.m.End(ctx, u.ID, nil); err != nil {
		t.Fatal(err)
	}
	if state, parts := f.stored(t, u.ID); state != string(undo.Used) || parts != "[]" || strings.Join(f.rules.finished, " ") != "gone/refused" {
		t.Errorf("state %s, parts %s, finished %v", state, parts, f.rules.finished)
	}
}

// An undo that is live again keeps the parts still to put back, and finishes, before it drops them,
// those that it neither put back nor keeps: refused for good, still as the change left them.
func TestLiveAgainFinishesWhatItDrops(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	u := f.record(t, plan(undo.User, "run"), part("back"), part("refused"), part("kept"))
	if _, err := f.m.Take(ctx, u.ID, undo.User); err != nil {
		t.Fatal(err)
	}
	f.rules.set("back", undo.AsBefore)
	if err := f.m.End(ctx, u.ID, []undo.Part{part("kept")}); err != nil {
		t.Fatal(err)
	}
	if got := strings.Join(f.rules.finished, " "); got != "run/refused" {
		t.Errorf("finished %q, want the one refused for good", got)
	}
	if got, err := f.m.Get(ctx, u.ID, undo.User); err != nil || ids(got.Parts) != "kept" || got.State != undo.Live {
		t.Errorf("%+v %v, want live with the kept part", got, err)
	}
}
