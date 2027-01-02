package thread

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/store/undo"
)

// How a snooze's or a pin's part stands: one row where it stands as the call left it, one for
// each way it moved on.
func TestStandsRemindedTable(t *testing.T) {
	t.Parallel()
	at := time.UnixMilli(1_700_000_000_000)
	later := at.Add(time.Hour)
	snoozed := Reminded{Thread: "s-1", After: &Reminder{Until: at.UnixMilli()}}
	resnoozed := Reminded{Thread: "s-1", Before: &Reminder{Until: later.UnixMilli()}, After: &Reminder{Until: at.UnixMilli()}}
	pinned := Reminded{Thread: "s-1", Before: &Reminder{Until: at.UnixMilli()}, PinnedAfter: true}
	tests := []struct {
		name  string
		r     Reminded
		s     Thread
		found bool
		want  undo.Where
		why   string
	}{
		{"snoozed as it left it", snoozed, Thread{ID: "s-1", SnoozedUntil: at}, true, undo.AsLeft, ""},
		{"unsnoozed since, as before", snoozed, Thread{ID: "s-1"}, true, undo.AsBefore, ""},
		{"woke since", snoozed, Thread{ID: "s-1", Status: StatusNeedsAttention, StatusReason: ReasonSnoozeEnded}, true, undo.Moved, "it woke since"},
		{"unsnoozed since", resnoozed, Thread{ID: "s-1"}, true, undo.Moved, "it was unsnoozed since"},
		{"snoozed again since", snoozed, Thread{ID: "s-1", SnoozedUntil: later.Add(time.Hour)}, true, undo.Moved, "it was snoozed again since"},
		{"saved for later since", snoozed, Thread{ID: "s-1", SavedAt: at}, true, undo.Moved, "it was saved for later since"},
		{"archived since", snoozed, Thread{ID: "s-1", ArchivedAt: at}, true, undo.Moved, "it was archived since"},
		{"pinned since", snoozed, Thread{ID: "s-1", SnoozedUntil: at, Pinned: true}, true, undo.Moved, "it was pinned since"},
		{"pinned as it left it", pinned, Thread{ID: "s-1", Pinned: true}, true, undo.AsLeft, ""},
		{"unpinned since", pinned, Thread{ID: "s-1"}, true, undo.Moved, "it was unpinned since"},
		{"removed since", snoozed, Thread{}, false, undo.Gone, "the thread was removed since"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if w, why := StandsReminded(tt.s, tt.found, tt.r); w != tt.want || why != tt.why {
				t.Errorf("= %v %q, want %v %q", w, why, tt.want, tt.why)
			}
		})
	}
}

// remindedCall is a call that records its undo in an undo store in the same database.
func remindedCall(e *env) (context.Context, *undo.Recorder) {
	r := undo.New(undo.Options{DB: e.m.opts.DB}).Recorder(undo.Plan{Command: "thread.snooze", Principal: undo.User, Class: undo.Exact, Label: "Snoozed"})
	return undo.WithRecorder(e.ctx(), r), r
}

// theReminded is the one part of u.
func theReminded(t *testing.T, u *undo.Undo) Reminded {
	t.Helper()
	if u == nil || len(u.Parts) != 1 {
		t.Fatalf("undo %+v, want one part", u)
	}
	r, err := ParseReminded(u.Parts[0])
	if err != nil {
		t.Fatal(err)
	}
	return r
}

// Each call records the pin and the reminder it found, and its way back gives them back: the
// thread then stands as before.
func TestSnoozeUndoPutsBack(t *testing.T) {
	t.Parallel()
	hour := func() time.Time { return time.Now().Add(time.Hour).Truncate(time.Millisecond) }
	tests := []struct {
		name string
		// before sets the thread up; call is the change the undo takes back, back its way back.
		before func(e *env, id string)
		call   func(ctx context.Context, e *env, id string) error
		back   func(ctx context.Context, e *env, id string) error
	}{
		{name: "a snooze", call: func(ctx context.Context, e *env, id string) error {
			_, err := e.m.Snooze(ctx, id, hour())
			return err
		}},
		{name: "a snooze over another", before: func(e *env, id string) {
			if _, err := e.m.Snooze(e.ctx(), id, hour().Add(time.Hour)); err != nil {
				e.t.Fatal(err)
			}
		}, call: func(ctx context.Context, e *env, id string) error {
			_, err := e.m.Snooze(ctx, id, hour())
			return err
		}},
		{name: "a save over a snooze", before: func(e *env, id string) {
			if _, err := e.m.Snooze(e.ctx(), id, hour()); err != nil {
				e.t.Fatal(err)
			}
		}, call: func(ctx context.Context, e *env, id string) error {
			_, err := e.m.SaveForLater(ctx, id)
			return err
		}},
		{name: "a save over auto-tidy's", before: func(e *env, id string) {
			e.m.update(id, true, func(rec *record) {
				rec.s.SavedAt, rec.s.AutoSavedAfter = time.Now().Add(-time.Hour).Truncate(time.Millisecond), 24*time.Hour
			})
		}, call: func(ctx context.Context, e *env, id string) error {
			_, err := e.m.SaveForLater(ctx, id)
			return err
		}},
		{name: "an unsnooze", before: func(e *env, id string) {
			if _, err := e.m.SaveForLater(e.ctx(), id); err != nil {
				e.t.Fatal(err)
			}
		}, call: func(ctx context.Context, e *env, id string) error {
			_, err := e.m.Snooze(ctx, id, time.Time{})
			return err
		}},
		{name: "a snooze of an archived thread", before: func(e *env, id string) {
			if _, err := e.m.Archive(e.ctx(), id, true); err != nil {
				e.t.Fatal(err)
			}
		}, call: func(ctx context.Context, e *env, id string) error {
			_, err := e.m.Snooze(ctx, id, hour())
			return err
		}},
		{name: "a pin that ends a snooze", before: func(e *env, id string) {
			if _, err := e.m.Snooze(e.ctx(), id, hour()); err != nil {
				e.t.Fatal(err)
			}
		}, call: func(ctx context.Context, e *env, id string) error {
			_, err := e.m.Pin(ctx, id, true)
			return err
		}, back: func(ctx context.Context, e *env, id string) error {
			_, err := e.m.Pin(ctx, id, false)
			return err
		}},
		{name: "an unpin of a snoozed thread", before: func(e *env, id string) {
			if _, err := e.m.Pin(e.ctx(), id, true); err != nil {
				e.t.Fatal(err)
			}
			if _, err := e.m.Snooze(e.ctx(), id, hour()); err != nil {
				e.t.Fatal(err)
			}
		}, call: func(ctx context.Context, e *env, id string) error {
			_, err := e.m.Pin(ctx, id, false)
			return err
		}, back: func(ctx context.Context, e *env, id string) error {
			_, err := e.m.Pin(ctx, id, true)
			return err
		}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			e := newEnv(t)
			id := e.stopped("x").ID
			if tt.before != nil {
				tt.before(e, id)
			}
			was := e.snapshot(id)
			ctx, rec := remindedCall(e)
			if err := tt.call(ctx, e, id); err != nil {
				t.Fatal(err)
			}
			u, warning := rec.Made(ctx)
			if warning != "" {
				t.Fatal(warning)
			}
			r := theReminded(t, u)
			if w, why := e.m.StandsReminded(r); w != undo.AsLeft {
				t.Fatalf("after the call: %v %q", w, why)
			}
			back := tt.back
			if back == nil {
				back = func(ctx context.Context, e *env, id string) error {
					_, err := e.m.Snooze(ctx, id, time.Time{})
					return err
				}
			}
			if err := back(UndoingReminded(e.ctx(), r), e, id); err != nil {
				t.Fatalf("way back: %v", err)
			}
			got := e.snapshot(id)
			if got.Pinned != was.Pinned || !got.SnoozedUntil.Equal(was.SnoozedUntil) || !got.SavedAt.Equal(was.SavedAt) || got.AutoSavedAfter != was.AutoSavedAfter {
				t.Errorf("put back pinned %t until %v saved %v auto %v, want %t %v %v %v", got.Pinned, got.SnoozedUntil, got.SavedAt, got.AutoSavedAfter,
					was.Pinned, was.SnoozedUntil, was.SavedAt, was.AutoSavedAfter)
			}
			if r.Unarchived != !was.ArchivedAt.IsZero() || !got.ArchivedAt.IsZero() {
				t.Errorf("unarchived %t, archived now %v: an archive the call ended stays ended", r.Unarchived, got.ArchivedAt)
			}
			if w, why := e.m.StandsReminded(r); w != undo.AsBefore {
				t.Errorf("after the way back: %v %q, want as before", w, why)
			}
		})
	}
}

// A call that changes nothing an undo puts back records nothing: a second save keeps the
// first's time, a pin of a pinned thread does nothing.
func TestSnoozeUndoRecordsNoChange(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	id := e.stopped("x").ID
	if _, err := e.m.SaveForLater(e.ctx(), id); err != nil {
		t.Fatal(err)
	}
	if _, err := e.m.Pin(e.ctx(), id, false); err != nil {
		t.Fatal(err)
	}
	for name, call := range map[string]func(ctx context.Context) error{
		"save again":  func(ctx context.Context) error { _, err := e.m.SaveForLater(ctx, id); return err },
		"unpin again": func(ctx context.Context) error { _, err := e.m.Pin(ctx, id, false); return err },
	} {
		ctx, rec := remindedCall(e)
		if err := call(ctx); err != nil {
			t.Fatal(err)
		}
		if u, _ := rec.Made(ctx); u != nil {
			t.Errorf("%s recorded %+v", name, u.Parts)
		}
	}
}

// A time that passed before the way back is put back, and the thread wakes at once, as it
// would have: the later snooze the undo takes back does not hold it.
func TestSnoozeUndoOfAPassedTime(t *testing.T) {
	t.Parallel()
	clock := newTestClock()
	e := newEnv(t, clock.opts())
	id := e.stopped("x").ID
	if _, err := e.m.Snooze(e.ctx(), id, clock.Now().Add(time.Hour)); err != nil {
		t.Fatal(err)
	}
	ctx, rec := remindedCall(e)
	if _, err := e.m.Snooze(ctx, id, clock.Now().Add(3*time.Hour)); err != nil {
		t.Fatal(err)
	}
	u, _ := rec.Made(ctx)
	r := theReminded(t, u)
	clock.advance(2 * time.Hour)
	if _, err := e.m.Snooze(UndoingReminded(e.ctx(), r), id, time.Time{}); err != nil {
		t.Fatal(err)
	}
	e.waitFor(id, "the wake", func(s Thread) bool { return !s.Snoozed() && woken(s) })
}

// Once the thread moved on, the way back is refused with undo.ErrMoved and changes nothing.
func TestSnoozeUndoRefusedOnceMoved(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name  string
		since func(e *env, id string)
		still func(s Thread) bool
	}{
		{name: "snoozed again", since: func(e *env, id string) {
			if _, err := e.m.Snooze(e.ctx(), id, time.Now().Add(5*time.Hour)); err != nil {
				e.t.Fatal(err)
			}
		}, still: func(s Thread) bool { return s.SnoozedUntil.After(time.Now().Add(4 * time.Hour)) }},
		{name: "archived", since: func(e *env, id string) {
			if _, err := e.m.Archive(e.ctx(), id, true); err != nil {
				e.t.Fatal(err)
			}
		}, still: func(s Thread) bool { return !s.ArchivedAt.IsZero() }},
		{name: "pinned", since: func(e *env, id string) {
			e.m.update(id, true, func(rec *record) { rec.s.Pinned = true }) // a pin keeps a snooze only here
		}, still: func(s Thread) bool { return s.Pinned && s.Snoozed() }},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			e := newEnv(t)
			id := e.stopped("x").ID
			if _, err := e.m.SaveForLater(e.ctx(), id); err != nil {
				t.Fatal(err)
			}
			ctx, rec := remindedCall(e)
			if _, err := e.m.Snooze(ctx, id, time.Now().Add(time.Hour)); err != nil {
				t.Fatal(err)
			}
			u, _ := rec.Made(ctx)
			r := theReminded(t, u)
			tt.since(e, id)
			if _, err := e.m.Snooze(UndoingReminded(e.ctx(), r), id, time.Time{}); !errors.Is(err, undo.ErrMoved) {
				t.Fatalf("way back: %v, want ErrMoved", err)
			}
			if s := e.snapshot(id); !tt.still(s) {
				t.Errorf("the refused way back changed it: %+v", s)
			}
		})
	}
}

// Snoozing a woken thread clears its "snooze ended"; the way back marks it again.
func TestSnoozeUndoOfAWokenThread(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	id := e.stopped("x").ID
	e.setThread(id, StateDisconnected, StatusNeedsAttention, ReasonSnoozeEnded)
	ctx, rec := remindedCall(e)
	if _, err := e.m.Snooze(ctx, id, time.Now().Add(time.Hour)); err != nil {
		t.Fatal(err)
	}
	u, _ := rec.Made(ctx)
	r := theReminded(t, u)
	if !r.Woke || woken(e.snapshot(id)) {
		t.Fatalf("part %+v, thread %+v: want the mark cleared and kept in the part", r, e.snapshot(id))
	}
	if _, err := e.m.Snooze(UndoingReminded(e.ctx(), r), id, time.Time{}); err != nil {
		t.Fatal(err)
	}
	if s := e.snapshot(id); s.Snoozed() || !woken(s) {
		t.Errorf("put back %+v, want listed with snooze ended", s)
	}
}

// A snooze until an event comes back as it was, watched again; one whose event happened
// meanwhile wakes the thread instead.
func TestSnoozeUndoOfAnEvent(t *testing.T) {
	t.Parallel()
	open := PullRequestInfo{Slug: "acme/web", Number: 7, State: "open", Checks: pending4, Title: "Fix login"}
	for _, closed := range []bool{false, true} {
		name := "watched again"
		if closed {
			name = "closed meanwhile"
		}
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			prs := newFakePRs(open)
			e := newEnv(t, prs.opts)
			s := e.eventSnoozed(EventSnooze{PullRequest: snoozePR, Condition: CondMerged})
			ctx, rec := remindedCall(e)
			if _, err := e.m.Snooze(ctx, s.ID, time.Now().Add(time.Hour)); err != nil {
				t.Fatal(err)
			}
			u, _ := rec.Made(ctx)
			r := theReminded(t, u)
			if len(e.snoozeSubs()) != 0 {
				t.Fatal("the event's subscription outlived the snooze that replaced it")
			}
			if closed {
				c := open
				c.State = "closed"
				prs.set(c)
			}
			if _, err := e.m.Snooze(UndoingReminded(e.ctx(), r), s.ID, time.Time{}); err != nil {
				t.Fatal(err)
			}
			got := e.snapshot(s.ID)
			if closed {
				if got.Snoozed() || !woken(got) {
					t.Errorf("put back %+v, want woken: its event can no longer happen", got)
				}
				return
			}
			if ev := got.SnoozeEvent; ev == nil || ev.Target != snoozePR || ev.Condition != CondMerged || !got.SavedAt.Equal(s.SavedAt) || len(e.snoozeSubs()) != 1 {
				t.Errorf("put back %+v (saved %v, was %v), want the same event watched", got.SnoozeEvent, got.SavedAt, s.SavedAt)
			}
		})
	}
}
