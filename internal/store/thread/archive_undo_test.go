package thread

import (
	"context"
	"errors"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/store/undo"
)

// How an archive's part stands: one row where it stands as the archive left it, one for each
// way it moved on.
func TestStandsArchivedTable(t *testing.T) {
	t.Parallel()
	at := time.UnixMilli(1_700_000_000_000)
	a := Archived{Thread: "s-1", At: at.UnixMilli()}
	tests := []struct {
		name  string
		s     Thread
		found bool
		want  undo.Where
		why   string
	}{
		{"archived as it left it", Thread{ID: "s-1", ArchivedAt: at}, true, undo.AsLeft, ""},
		{"unarchived since", Thread{ID: "s-1"}, true, undo.AsBefore, ""},
		{"archived again since", Thread{ID: "s-1", ArchivedAt: at.Add(time.Minute)}, true, undo.Moved, "it was archived again since"},
		{"removed since", Thread{}, false, undo.Gone, "the thread was removed since"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if w, why := StandsArchived(tt.s, tt.found, a); w != tt.want || why != tt.why {
				t.Errorf("= %v %q, want %v %q", w, why, tt.want, tt.why)
			}
		})
	}
}

// archivedLog is Options.Archived for a test: the threads whose worktree cleanup ran.
type archivedLog struct {
	mu  sync.Mutex
	ids []string
}

func (l *archivedLog) add(s Thread) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.ids = append(l.ids, s.ID)
}

func (l *archivedLog) got() []string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return slices.Clone(l.ids)
}

// archiveUndoEnv is an env whose worktree cleanup is logged, with a call that records its
// undo in an undo store in the same database.
func archiveUndoEnv(t *testing.T) (*env, *archivedLog, func() (context.Context, *undo.Recorder)) {
	t.Helper()
	log := &archivedLog{}
	e := newEnv(t, func(o *Options) { o.Archived = log.add })
	call := func() (context.Context, *undo.Recorder) {
		r := undo.New(undo.Options{DB: e.m.opts.DB}).Recorder(undo.Plan{Command: "thread.archive", Principal: undo.User, Class: undo.Compensating, Label: "Archived"})
		return undo.WithRecorder(e.ctx(), r), r
	}
	return e, log, call
}

func parts(t *testing.T, u *undo.Undo) map[string]Archived {
	t.Helper()
	if u == nil {
		t.Fatal("no undo")
	}
	out := map[string]Archived{}
	for _, p := range u.Parts {
		a, err := ParseArchived(p)
		if err != nil {
			t.Fatal(err)
		}
		out[p.ID] = a
	}
	return out
}

// An archive its call can undo records a part for the thread and for each live thread below
// it, and holds their worktrees: the cleanup waits for the undo's end. Without an undo, as
// before, it runs at once.
func TestArchiveUndoHoldsTheWorktree(t *testing.T) {
	t.Parallel()
	e, log, call := archiveUndoEnv(t)
	lead := e.create(CreateOptions{ProjectID: "r1", Name: "Lead"})
	kid := e.create(CreateOptions{ProjectID: "r1", Name: "Kid", CreatedBy: lead.ID})
	ctx, rec := call()
	if _, err := e.m.Archive(ctx, lead.ID, true); err != nil {
		t.Fatal(err)
	}
	u, warning := rec.Made(ctx)
	if warning != "" {
		t.Fatal(warning)
	}
	ps := parts(t, u)
	if len(ps) != 2 || !ps[lead.ID].HoldsWorktree || !ps[kid.ID].HoldsWorktree {
		t.Fatalf("parts %+v, want the lead's and the kid's, both holding", ps)
	}
	if got := log.got(); len(got) != 0 {
		t.Errorf("cleaned up %q while the undo lasts", got)
	}

	other := e.create(CreateOptions{ProjectID: "r1", Name: "Other"})
	if _, err := e.m.Archive(e.ctx(), other.ID, true); err != nil {
		t.Fatal(err)
	}
	if got := log.got(); !slices.Equal(got, []string{other.ID}) {
		t.Errorf("cleaned up %q, want %s at once: nothing can undo its archive", got, other.ID)
	}
}

// Finish runs the cleanup only where the thread is still archived as the archive left it: not
// after an unarchive, another archive or a removal. Running it twice asks the cleanup twice,
// which itself leaves what is gone (the daemon's archiveCleaner).
func TestFinishArchived(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name  string
		since func(e *env, id string)
		want  int
	}{
		{name: "as the archive left it", since: func(*env, string) {}, want: 1},
		{name: "unarchived since", since: func(e *env, id string) {
			if _, err := e.m.Archive(e.ctx(), id, false); err != nil {
				e.t.Fatal(err)
			}
		}},
		{name: "archived again since", since: func(e *env, id string) {
			if _, err := e.m.Archive(e.ctx(), id, false); err != nil {
				e.t.Fatal(err)
			}
			time.Sleep(2 * time.Millisecond) // another ArchivedAt
			if _, err := e.m.Archive(e.ctx(), id, true); err != nil {
				e.t.Fatal(err)
			}
		}, want: 1}, // the second archive's own cleanup, at once
		{name: "removed since", since: func(e *env, id string) {
			if err := e.m.Remove(e.ctx(), id); err != nil {
				e.t.Fatal(err)
			}
		}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			e, log, call := archiveUndoEnv(t)
			s := e.create(CreateOptions{ProjectID: "r1", Name: "Fix login"})
			ctx, rec := call()
			if _, err := e.m.Archive(ctx, s.ID, true); err != nil {
				t.Fatal(err)
			}
			u, _ := rec.Made(ctx)
			a := parts(t, u)[s.ID]
			tt.since(e, s.ID)
			e.m.FinishArchived(a)
			if got := len(log.got()); got != tt.want {
				t.Errorf("cleanups %d, want %d", got, tt.want)
			}
		})
	}
	t.Run("twice", func(t *testing.T) {
		t.Parallel()
		e, log, call := archiveUndoEnv(t)
		s := e.create(CreateOptions{ProjectID: "r1", Name: "Fix login"})
		ctx, rec := call()
		if _, err := e.m.Archive(ctx, s.ID, true); err != nil {
			t.Fatal(err)
		}
		u, _ := rec.Made(ctx)
		a := parts(t, u)[s.ID]
		e.m.FinishArchived(a)
		e.m.FinishArchived(a)
		if got := log.got(); !slices.Equal(got, []string{s.ID, s.ID}) {
			t.Errorf("cleanups %q", got)
		}
	})
}

// The way back brings back the thread and the worker archived with it, the pin, the reminder
// and the subscriptions of each to the other; it survives a restart. Once the thread is
// archived again, the old part is refused with undo.ErrMoved and changes nothing.
func TestArchiveUndoPutsBack(t *testing.T) {
	t.Parallel()
	e, log, call := archiveUndoEnv(t)
	lead := e.create(CreateOptions{ProjectID: "r1", Name: "Lead"})
	kid := e.create(CreateOptions{ProjectID: "r1", Name: "Kid", CreatedBy: lead.ID})
	for _, id := range []string{lead.ID, kid.ID} {
		if err := e.m.Close(e.ctx(), id); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := e.m.Pin(e.ctx(), lead.ID, true); err != nil {
		t.Fatal(err)
	}
	until := time.Now().Add(time.Hour).Truncate(time.Millisecond)
	if _, err := e.m.Snooze(e.ctx(), lead.ID, until); err != nil {
		t.Fatal(err)
	}
	// One that the idle kid does not meet now: it does not fire, and start the lead, at once.
	if _, err := e.m.Subscribe(e.ctx(), SubscribeOptions{SubscriberID: lead.ID, TargetThreadID: kid.ID, Condition: CondAttention, Repeat: true}); err != nil {
		t.Fatal(err)
	}
	ctx, rec := call()
	if _, err := e.m.Archive(ctx, lead.ID, true); err != nil {
		t.Fatal(err)
	}
	u, _ := rec.Made(ctx)
	ps := parts(t, u)
	if subs, _ := e.m.Subscriptions(e.ctx(), lead.ID); len(subs) != 0 {
		t.Fatalf("subscriptions after the archive: %+v", subs)
	}
	e.restart(func(o *Options) { o.Archived = log.add })

	for _, id := range []string{lead.ID, kid.ID} { // in the order undo.run puts them back
		if _, err := e.m.Archive(UndoingArchive(e.ctx(), ps[id]), id, false); err != nil {
			t.Fatalf("put back %s: %v", id, err)
		}
	}
	got := e.snapshot(lead.ID)
	if !got.ArchivedAt.IsZero() || !got.Pinned || !got.SnoozedUntil.Equal(until) {
		t.Errorf("lead put back archived %v pinned %t until %v, want unarchived, pinned, until %v", got.ArchivedAt, got.Pinned, got.SnoozedUntil, until)
	}
	if k := e.snapshot(kid.ID); !k.ArchivedAt.IsZero() {
		t.Errorf("kid still archived")
	}
	if subs, _ := e.m.Subscriptions(e.ctx(), lead.ID); len(subs) != 1 || subs[0].TargetID != kid.ID || subs[0].Condition != CondAttention || !subs[0].Repeat {
		t.Errorf("subscriptions put back %+v, want the lead's on the kid", subs)
	}
	if got := log.got(); len(got) != 0 {
		t.Errorf("cleaned up %q, though the archive was undone", got)
	}

	// Archived again: the first archive's part no longer stands.
	if _, err := e.m.Archive(e.ctx(), kid.ID, true); err != nil {
		t.Fatal(err)
	}
	if _, err := e.m.Archive(UndoingArchive(e.ctx(), ps[kid.ID]), kid.ID, false); !errors.Is(err, undo.ErrMoved) {
		t.Errorf("a way back over a later archive: %v, want ErrMoved", err)
	}
	if k := e.snapshot(kid.ID); k.ArchivedAt.IsZero() {
		t.Error("the refused way back unarchived the kid")
	}
}

// A thread that has a reminder again when the way back runs keeps it, not the one the
// archive took.
func TestArchiveUndoKeepsALaterReminder(t *testing.T) {
	t.Parallel()
	e, _, call := archiveUndoEnv(t)
	s := e.create(CreateOptions{ProjectID: "r1", Name: "Fix login"})
	if err := e.m.Close(e.ctx(), s.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := e.m.Snooze(e.ctx(), s.ID, time.Now().Add(time.Hour)); err != nil {
		t.Fatal(err)
	}
	ctx, rec := call()
	if _, err := e.m.Archive(ctx, s.ID, true); err != nil {
		t.Fatal(err)
	}
	u, _ := rec.Made(ctx)
	a := parts(t, u)[s.ID]
	if a.Reminder == nil || a.Reminder.Until == 0 {
		t.Fatalf("the part keeps no reminder: %+v", a)
	}
	e.m.update(s.ID, true, func(rec *record) { rec.s.SavedAt = time.Now() })
	if _, err := e.m.Archive(UndoingArchive(e.ctx(), a), s.ID, false); err != nil {
		t.Fatal(err)
	}
	if got := e.snapshot(s.ID); !got.SnoozedUntil.IsZero() || got.SavedAt.IsZero() {
		t.Errorf("until %v saved %v, want the save for later kept", got.SnoozedUntil, got.SavedAt)
	}
}
