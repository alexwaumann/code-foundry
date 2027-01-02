package threadtest

import (
	"cmp"
	"context"
	"fmt"
	"maps"
	"time"

	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
)

// remindedCall is mutate for a snooze or a pin (ctx's call): the pin and the reminder it found go
// in the call's undo (thread.Reminded), as the Manager's save records them, and the way back of
// one (thread.UndoingReminded) puts them back instead (putBackReminded).
func (f *Fake) remindedCall(ctx context.Context, call, id string, fn func(*thread.Thread) error) (thread.Thread, error) {
	if r, ok := thread.UndoingRemindedIn(ctx, id); ok {
		return f.putBackReminded(id, r)
	}
	var before thread.Thread
	s, err := f.mutate(call, id, func(s *thread.Thread) error {
		before = *s
		return fn(s)
	})
	if err != nil || f.DB == nil || undo.From(ctx) == nil {
		return s, err
	}
	r := thread.Reminded{Thread: id, Before: thread.ReminderOf(before), After: thread.ReminderOf(s), PinnedBefore: before.Pinned, PinnedAfter: s.Pinned,
		Unarchived: !before.ArchivedAt.IsZero() && s.ArchivedAt.IsZero()}
	if w, _ := thread.StandsReminded(s, true, r); w == undo.AsBefore && !r.Unarchived {
		return s, nil // nothing an undo puts back changed
	}
	return s, recordUndo(ctx, f.DB, []undo.Part{r.Part()})
}

// putBackReminded records "PutBackReminded <id>" and gives the thread back the pin and the
// reminder r says it had, while it still has what r's call left (else undo.ErrMoved). A time
// that passed meanwhile wakes it at once ("snooze ended"), as the Manager's does.
func (f *Fake) putBackReminded(id string, r thread.Reminded) (thread.Thread, error) {
	return f.mutate("PutBackReminded "+id, id, func(s *thread.Thread) error {
		if w, why := thread.StandsReminded(*s, true, r); w != undo.AsLeft {
			return fmt.Errorf("%w: %s", undo.ErrMoved, cmp.Or(why, "it is as it was before already"))
		}
		s.Pinned = r.PinnedBefore
		s.SnoozedUntil, s.SavedAt, s.AutoSavedAfter, s.SnoozeEvent = time.Time{}, time.Time{}, 0, nil
		if b := r.Before; b != nil {
			if b.Until != 0 {
				s.SnoozedUntil = time.UnixMilli(b.Until)
			}
			if b.Saved != 0 {
				s.SavedAt = time.UnixMilli(b.Saved)
			}
			s.AutoSavedAfter = b.AutoSaved
			if e := b.Event; e != nil {
				ev := &thread.SnoozeEvent{SubscriptionID: "sub-snooze", Kind: thread.TargetPullRequest, Target: e.PullRequest, Condition: e.Condition,
					Args: maps.Clone(e.Args), Since: f.Now()}
				if e.Plugin != "" {
					ev.Kind, ev.Target, ev.Condition = thread.TargetPlugin, e.Plugin, thread.CondFired
				}
				s.SnoozeEvent = ev
			}
		}
		if !s.SnoozedUntil.IsZero() && !s.SnoozedUntil.After(f.Now()) {
			s.SnoozedUntil = time.Time{}
			s.Status, s.StatusReason = thread.StatusNeedsAttention, thread.ReasonSnoozeEnded
		}
		if r.Woke {
			s.Status, s.StatusReason = thread.StatusNeedsAttention, thread.ReasonSnoozeEnded
		}
		return nil
	})
}

// StandsReminded implements thread.Store.
func (f *Fake) StandsReminded(r thread.Reminded) (undo.Where, string) {
	f.mu.Lock()
	s, ok := f.byID[r.Thread]
	f.mu.Unlock()
	return thread.StandsReminded(s, ok, r)
}
