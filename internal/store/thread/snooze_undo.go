package thread

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"

	"github.com/alexwaumann/code-foundry/internal/store/undo"
)

// The undo of a snooze, a save for later, an unsnooze and a pin (thread.snooze, thread.pin): in
// the transaction that saves the row, the store records for each thread its pin and its reminder
// before the call and after it (Reminded). A way back (UndoingReminded) puts both back only while
// the thread still has what the call left, under the store's lock. A reminder whose time passed
// meanwhile is put back and wakes the thread at once, as the time would have; a snooze until an
// event is set up again (SnoozeUntilEvent asks GitHub or the plugin), and wakes the thread when
// the event happened meanwhile. An archive that the call ended (a pin or a snooze unarchives)
// stays ended: the command says so.

// Reminded is one thread's part of the undo of a snooze or a pin.
type Reminded struct {
	Thread string `json:"thread"`
	// Before and After are its reminder before the call and after it; nil for none.
	Before *Reminder `json:"before,omitempty"`
	After  *Reminder `json:"after,omitempty"`
	// PinnedBefore and PinnedAfter are its pin before the call and after it.
	PinnedBefore bool `json:"pinnedBefore,omitempty"`
	PinnedAfter  bool `json:"pinnedAfter,omitempty"`
	// Woke: the call cleared the "snooze ended" an earlier wake left, which the way back marks again.
	Woke bool `json:"woke,omitempty"`
	// Unarchived: the call unarchived the thread. Its undo leaves it so.
	Unarchived bool `json:"unarchived,omitempty"`
}

// remindedParts are rec's part of ctx's call's undo, a snooze or a pin that found the thread
// pinned or not, with reminder, woken or not, and that unarchived it or not: none when the call
// records no undo, or changed nothing that one puts back.
func remindedParts(ctx context.Context, rec *record, pinned bool, reminder *Reminder, woke, unarchived bool) []undo.Part {
	if undo.From(ctx) == nil {
		return nil
	}
	r := Reminded{Thread: rec.s.ID, Before: reminder, After: ReminderOf(rec.s), PinnedBefore: pinned, PinnedAfter: rec.s.Pinned, Woke: woke,
		Unarchived: unarchived}
	if !woke && !unarchived && r.PinnedBefore == r.PinnedAfter && sameReminder(r.Before, r.After) {
		return nil
	}
	return []undo.Part{r.Part()}
}

// woken reports whether s carries the "snooze ended" a wake left.
func woken(s Thread) bool {
	return s.Status == StatusNeedsAttention && s.StatusReason == ReasonSnoozeEnded
}

// Part is r as an undo records it.
func (r Reminded) Part() undo.Part {
	data, _ := json.Marshal(r) // strings, numbers and maps of strings alone
	return undo.Part{ID: r.Thread, Data: data}
}

// ParseReminded is the Reminded of an undo's part.
func ParseReminded(p undo.Part) (Reminded, error) {
	var r Reminded
	if err := json.Unmarshal(p.Data, &r); err != nil {
		return Reminded{}, fmt.Errorf("thread: the part %s of an undo: %w", p.ID, err)
	}
	if r.Thread == "" {
		return Reminded{}, fmt.Errorf("thread: the part %s of an undo is no snooze's or pin's", p.ID)
	}
	return r, nil
}

// sameReminder reports whether a and b are the same reminder (nil for none).
func sameReminder(a, b *Reminder) bool {
	if a == nil || b == nil {
		return a == b
	}
	if a.Until != b.Until || a.Saved != b.Saved || a.AutoSaved != b.AutoSaved || (a.Event == nil) != (b.Event == nil) {
		return false
	}
	if a.Event == nil {
		return true
	}
	x, y := a.Event, b.Event
	return x.PullRequest == y.PullRequest && x.Condition == y.Condition && x.Plugin == y.Plugin && maps.Equal(x.Args, y.Args)
}

// StandsReminded is how thread s (found: it is there) stands beside the snooze or the pin that r
// is a part of: with the pin and the reminder the call left (as it left it), with those it had
// before (as before), or changed since: woken, unsnoozed, snoozed again, pinned or unpinned,
// archived. Every call it records leaves the thread unarchived.
func StandsReminded(s Thread, found bool, r Reminded) (undo.Where, string) {
	if !found {
		return undo.Gone, "the thread was removed since"
	}
	if !s.ArchivedAt.IsZero() {
		return undo.Moved, "it was archived since"
	}
	now := ReminderOf(s)
	switch {
	case s.Pinned == r.PinnedAfter && sameReminder(now, r.After):
		return undo.AsLeft, ""
	case r.After != nil && now == nil && woken(s) && !r.Woke:
		return undo.Moved, "it woke since" // the snooze the call set ended
	case s.Pinned == r.PinnedBefore && sameReminder(now, r.Before):
		return undo.AsBefore, ""
	case !sameReminder(now, r.After) && now == nil:
		return undo.Moved, "it was unsnoozed since"
	case !sameReminder(now, r.After) && now.Event == nil && now.Until == 0:
		return undo.Moved, "it was saved for later since"
	case !sameReminder(now, r.After):
		return undo.Moved, "it was snoozed again since"
	case s.Pinned:
		return undo.Moved, "it was pinned since"
	}
	return undo.Moved, "it was unpinned since"
}

// StandsReminded is how the thread of r stands now (StandsReminded).
func (m *Manager) StandsReminded(r Reminded) (undo.Where, string) {
	m.mu.Lock()
	rec, ok := m.recs[r.Thread]
	var s Thread
	if ok {
		s = rec.s
	}
	m.mu.Unlock()
	return StandsReminded(s, ok, r)
}

type undoingRemindedKey struct{}

// UndoingReminded is ctx for the call that puts back the part r of a snooze's or a pin's undo
// (thread.snooze and thread.pin hand it to Snooze and Pin): the store puts back the pin and the
// reminder only while the thread still has what that call left, and refuses with undo.ErrMoved
// otherwise.
func UndoingReminded(ctx context.Context, r Reminded) context.Context {
	return context.WithValue(ctx, undoingRemindedKey{}, r)
}

// UndoingRemindedIn is the part of a snooze's or a pin's undo that ctx's call puts back, for
// thread id.
func UndoingRemindedIn(ctx context.Context, id string) (Reminded, bool) {
	r, ok := ctx.Value(undoingRemindedKey{}).(Reminded)
	return r, ok && r.Thread == id
}

// refuseMovedReminded refuses ctx's way back of r when rec no longer stands as the call it takes
// back left it. Callers hold m.mu.
func refuseMovedReminded(rec *record, r Reminded) error {
	if w, why := StandsReminded(rec.s, true, r); w != undo.AsLeft {
		return fmt.Errorf("%w: %s", undo.ErrMoved, cmp.Or(why, "it is as it was before already"))
	}
	return nil
}

// putBackReminded is the way back of r, for Snooze and Pin: the thread gets back the pin and the
// reminder it had before the call. A time or a save goes back as a snooze does (putAway, which
// checks r under the lock); a time that passed meanwhile then wakes the thread at once. An event
// is set up again (SnoozeUntilEvent); one that happened meanwhile wakes the thread. None, or the
// reminder the call left as it was, goes back under the lock alone (putBackListed).
func (m *Manager) putBackReminded(ctx context.Context, id string, r Reminded) (Thread, error) {
	b := r.Before
	switch {
	case sameReminder(b, r.After):
		return m.putBackListed(ctx, id, r, false)
	case b == nil:
		return m.putBackListed(ctx, id, r, true)
	case b.Event != nil:
		ev := EventSnooze{PullRequest: b.Event.PullRequest, Condition: b.Event.Condition, Plugin: b.Event.Plugin, Args: maps.Clone(b.Event.Args)}
		s, err := m.SnoozeUntilEvent(ctx, id, ev)
		if past := (eventPastError{}); errors.As(err, &past) {
			m.log.Info("the event of a snooze an undo puts back happened meanwhile: the thread wakes", "thread", id, "err", err)
			return m.putBackListed(ctx, id, r, true)
		}
		return s, err
	}
	s, err := m.putAway(ctx, id, func(rec *record) {
		rec.s.SnoozedUntil, rec.s.SavedAt, rec.s.AutoSavedAfter = fromMillis(b.Until), fromMillis(b.Saved), b.AutoSaved
	})
	if err != nil {
		return Thread{}, err
	}
	m.log.Info("snooze put back by an undo", "thread", id)
	if b.Until != 0 && !fromMillis(b.Until).After(m.opts.Now()) {
		m.wakeSnoozed() // its time passed meanwhile: it wakes as it would have
		return m.Get(ctx, id)
	}
	return s, nil
}

// putBackListed is the way back of r where the thread is listed after it, or keeps the
// reminder it has: under m.mu it checks r, puts back the pin, and ends the reminder the call
// left (unsnooze: the thread had none, or its event happened meanwhile, which then wakes it);
// then the "snooze ended" the call cleared is marked again.
func (m *Manager) putBackListed(ctx context.Context, id string, r Reminded, unsnooze bool) (Thread, error) {
	m.mu.Lock()
	rec, err := m.record(id)
	if err != nil {
		m.mu.Unlock()
		return Thread{}, err
	}
	if err := refuseMovedReminded(rec, r); err != nil {
		m.mu.Unlock()
		return Thread{}, err
	}
	if err := m.refuseHeldLocked(rec, askedBy(ctx), false, unsnooze, "dismiss the snooze of"); err != nil {
		m.mu.Unlock()
		return Thread{}, err
	}
	changed := rec.s.Pinned != r.PinnedBefore
	rec.s.Pinned = r.PinnedBefore
	if unsnooze {
		m.dropPutAwayLocked(rec, "the thread was unsnoozed")
		changed = m.unsnoozeLocked(rec) || changed
	}
	if changed {
		m.commitLocked(rec, true)
	}
	m.mu.Unlock()
	// The wake the call cleared, or the one an event that happened meanwhile would have made.
	if r.Woke || unsnooze && r.Before != nil {
		if err := m.setSnoozeEnded(ctx, id, true); err != nil {
			m.log.Warn("mark snooze ended on a thread an undo put back", "thread", id, "err", err)
		}
	}
	m.log.Info("pin and snooze put back by an undo", "thread", id)
	return m.Get(ctx, id)
}

// eventPastError is a snooze until an event that already happened, or can no longer happen (the
// pull request closed): there is nothing to wait for.
type eventPastError struct{ error }

func (e eventPastError) Unwrap() error { return e.error }
