package thread

import (
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"slices"
	"time"

	"github.com/alexwaumann/code-foundry/internal/store/undo"
)

// The undo of an archive (thread.archive, and space.remove with its threads). In the
// transaction that stamps a thread's ArchivedAt, the store records a part for it (Archived):
// the ArchivedAt it set, whether it was pinned, the reminder the archive cleared, and the
// wake subscriptions of it and to it that the archive deleted. Its worktree cleanup then
// waits for the undo's end: FinishArchived runs it (Options.Archived) where the thread is
// still archived with that ArchivedAt, and the daemon's cleanups keep the worktree until
// then. A way back (UndoingArchive) unarchives the thread only while it still is so, under
// the store's lock, and puts back the pin, the reminder, and each subscription once both
// its ends are back. The stopped turn, the shells, the background work, the queued wakes
// and what the thread asked the user do not come back.

// Archived is one thread's part of an archive's undo.
type Archived struct {
	Thread string `json:"thread"`
	// At is the ArchivedAt this archive set, in Unix ms.
	At int64 `json:"archivedAt"`
	// HoldsWorktree marks the part of an archive whose worktree cleanup waits for the undo's
	// end: every recorded one.
	HoldsWorktree bool               `json:"holdsWorktree"`
	Pinned        bool               `json:"pinned,omitempty"`
	Reminder      *Reminder          `json:"reminder,omitempty"`
	Subscriptions []KeptSubscription `json:"subscriptions,omitempty"`
	// Stopped: the archive cut a turn off (or a pending request).
	Stopped bool `json:"stopped,omitempty"`
}

// Reminder is a thread's snooze as an undo keeps it: a time, a save for later (with the
// daemon's auto-tidy mark), or an event, which is a save for later watched by a
// subscription.
type Reminder struct {
	Until     int64          `json:"until,omitempty"` // Unix ms
	Saved     int64          `json:"saved,omitempty"` // Unix ms
	AutoSaved time.Duration  `json:"autoSaved,omitempty"`
	Event     *ReminderEvent `json:"event,omitempty"`
}

// ReminderEvent is what a snooze until an event waits for, as SnoozeUntilEvent takes it.
type ReminderEvent struct {
	PullRequest string            `json:"pullRequest,omitempty"` // "owner/name#123"
	Condition   Condition         `json:"condition,omitempty"`
	Plugin      string            `json:"plugin,omitempty"` // "<plugin>/<source>"
	Args        map[string]string `json:"args,omitempty"`
}

// KeptSubscription is a wake subscription an archive deleted, as its undo keeps it.
type KeptSubscription struct {
	ID          string            `json:"id"`
	Subscriber  string            `json:"subscriber"`
	Kind        TargetKind        `json:"kind"`
	Target      string            `json:"target"`
	Condition   Condition         `json:"condition"`
	Args        map[string]string `json:"args,omitempty"`
	Repeat      bool              `json:"repeat,omitempty"`
	Note        string            `json:"note,omitempty"`
	CreatedAt   int64             `json:"createdAt"`
	FiredCount  int               `json:"firedCount,omitempty"`
	LastFiredAt int64             `json:"lastFiredAt,omitempty"`
}

// ReminderOf is s's reminder; nil for none.
func ReminderOf(s Thread) *Reminder {
	if !s.Snoozed() {
		return nil
	}
	r := &Reminder{Until: millis(s.SnoozedUntil), Saved: millis(s.SavedAt), AutoSaved: s.AutoSavedAfter}
	if e := s.SnoozeEvent; e != nil {
		ev := &ReminderEvent{Condition: e.Condition, Args: maps.Clone(e.Args)}
		if e.Kind == TargetPlugin {
			ev.Plugin, ev.Condition = e.Target, ""
		} else {
			ev.PullRequest = e.Target
		}
		r.Event = ev
	}
	return r
}

func keepSubscription(s Subscription) KeptSubscription {
	return KeptSubscription{ID: s.ID, Subscriber: s.SubscriberID, Kind: s.TargetKind, Target: s.TargetID, Condition: s.Condition,
		Args: maps.Clone(s.Args), Repeat: s.Repeat, Note: s.Note, CreatedAt: millis(s.CreatedAt), FiredCount: s.FiredCount,
		LastFiredAt: millis(s.LastFiredAt)}
}

func (k KeptSubscription) subscription() Subscription {
	return Subscription{ID: k.ID, SubscriberID: k.Subscriber, TargetKind: k.Kind, TargetID: k.Target, Condition: k.Condition,
		Args: maps.Clone(k.Args), Repeat: k.Repeat, Note: k.Note, CreatedAt: fromMillis(k.CreatedAt), FiredCount: k.FiredCount,
		LastFiredAt: fromMillis(k.LastFiredAt)}
}

// archivedPart is the part of rec's archive, which set ArchivedAt, before which the thread
// was pinned or not and had reminder.
func archivedPart(rec *record, pinned bool, reminder *Reminder, stopped bool) undo.Part {
	a := Archived{Thread: rec.s.ID, At: rec.s.ArchivedAt.UnixMilli(), HoldsWorktree: true, Pinned: pinned, Reminder: reminder, Stopped: stopped}
	for _, s := range rec.archiveSubs {
		// An action run's does not outlive its run, nor the daemon (loadSubscriptionState).
		if s.TargetKind != TargetActionRun {
			a.Subscriptions = append(a.Subscriptions, keepSubscription(s))
		}
	}
	return a.Part()
}

// Part is a as an undo records it.
func (a Archived) Part() undo.Part {
	data, _ := json.Marshal(a) // strings, numbers and maps of strings alone
	return undo.Part{ID: a.Thread, Data: data}
}

// ParseArchived is the Archived of an undo's part.
func ParseArchived(p undo.Part) (Archived, error) {
	var a Archived
	if err := json.Unmarshal(p.Data, &a); err != nil {
		return Archived{}, fmt.Errorf("thread: the part %s of an undo: %w", p.ID, err)
	}
	if a.Thread == "" || a.At == 0 {
		return Archived{}, fmt.Errorf("thread: the part %s of an undo is no archive's", p.ID)
	}
	return a, nil
}

// StandsArchived is how thread s (found: it is there) stands beside the archive that a is a
// part of: archived with the ArchivedAt that archive set (as it left it), not archived (as
// before: unarchived since), archived again by another call, or removed.
func StandsArchived(s Thread, found bool, a Archived) (undo.Where, string) {
	switch {
	case !found:
		return undo.Gone, "the thread was removed since"
	case s.ArchivedAt.IsZero():
		return undo.AsBefore, ""
	case s.ArchivedAt.UnixMilli() == a.At:
		return undo.AsLeft, ""
	}
	return undo.Moved, "it was archived again since"
}

// StandsArchived is how the thread of a stands now (StandsArchived).
func (m *Manager) StandsArchived(a Archived) (undo.Where, string) {
	m.mu.Lock()
	rec, ok := m.recs[a.Thread]
	var s Thread
	if ok {
		s = rec.s
	}
	m.mu.Unlock()
	return StandsArchived(s, ok, a)
}

// FinishArchived is the end of an archive's undo that was not used for a's thread: its
// worktree cleanup runs (Options.Archived) while the thread is still archived with the
// ArchivedAt that archive set. It is safe to run twice, and after the thread was unarchived,
// archived again or removed: then there is nothing to do, and the cleanup itself leaves a
// worktree that is gone, that a thread is on, or that has uncommitted work.
func (m *Manager) FinishArchived(a Archived) {
	m.mu.Lock()
	rec, ok := m.recs[a.Thread]
	var s Thread
	if ok {
		s = rec.s
	}
	m.mu.Unlock()
	if w, _ := StandsArchived(s, ok, a); w != undo.AsLeft || m.opts.Archived == nil {
		return
	}
	m.log.Info("the undo of an archive ended: its worktrees are cleaned up", "thread", a.Thread)
	m.opts.Archived(s)
}

type undoingArchiveKey struct{}

// UndoingArchive is ctx for the call that puts back the part a of an archive's undo (an
// unarchive of a's thread): the store unarchives it only while it is still archived with the
// ArchivedAt that archive set, and refuses with undo.ErrMoved otherwise.
func UndoingArchive(ctx context.Context, a Archived) context.Context {
	return context.WithValue(ctx, undoingArchiveKey{}, a)
}

// UndoingArchiveIn is the part of an archive's undo that ctx's call puts back, for thread id.
func UndoingArchiveIn(ctx context.Context, id string) (Archived, bool) {
	a, ok := ctx.Value(undoingArchiveKey{}).(Archived)
	return a, ok && a.Thread == id
}

// putBackLocked is the rest of a's way back on rec, just unarchived: the pin and the
// reminder, where the thread has none now; a reminder whose time passed wakes it as any
// does (wakeSnoozed). event is a snooze until an event, which the caller sets without m.mu
// (SnoozeUntilEvent asks GitHub or a plugin). Callers hold m.mu.
func (m *Manager) putBackLocked(rec *record, a Archived) (changed bool, event *ReminderEvent) {
	if a.Pinned && !rec.s.Pinned {
		rec.s.Pinned, changed = true, true
	}
	r := a.Reminder
	if r == nil || rec.s.Snoozed() {
		return changed, nil
	}
	if r.Event != nil {
		return changed, r.Event
	}
	rec.s.SnoozedUntil, rec.s.SavedAt, rec.s.AutoSavedAfter = fromMillis(r.Until), fromMillis(r.Saved), r.AutoSaved
	return true, nil
}

// undoSub is a subscription an archive's undo puts back once both its ends are back, and
// until when it waits for them.
type undoSub struct {
	sub   Subscription
	until time.Time
}

// undoSubsWait is how long a subscription an archive's undo put back waits for the other of
// its ends: the undo puts back its threads one after another, in one run.
const undoSubsWait = time.Minute

// putBackSubscriptionsLocked adds subs, which an archive deleted, to those that wait for
// their ends, and puts back each whose subscriber and target are there and not archived, and
// which is not there again. Callers hold m.mu, and not m.subs.mu.
func (m *Manager) putBackSubscriptionsLocked(subs []KeptSubscription) {
	s := m.subs
	if s == nil {
		return
	}
	now := m.opts.Now()
	for _, k := range subs {
		m.undoSubs = append(m.undoSubs, undoSub{sub: k.subscription(), until: now.Add(undoSubsWait)})
	}
	live := func(id string) (Thread, bool) {
		rec, ok := m.recs[id]
		if !ok || !rec.s.ArchivedAt.IsZero() || rec.s.Removing {
			return Thread{}, false
		}
		return rec.s, true
	}
	var back []string
	s.mu.Lock()
	m.undoSubs = slices.DeleteFunc(m.undoSubs, func(u undoSub) bool {
		sub := u.sub
		if _, there := s.byID[sub.ID]; there {
			return true
		}
		if _, ok := live(sub.SubscriberID); !ok {
			return now.After(u.until)
		}
		r := &subRec{s: sub}
		if sub.TargetKind == TargetThread {
			target, ok := live(sub.TargetID)
			if !ok {
				return now.After(u.until)
			}
			r.sat = Meets(sub.Condition, target) // it waits for the next transition into it, as at a start
		}
		if err := saveSubscription(context.Background(), s.db, sub); err != nil {
			m.log.Warn("put back a wake subscription an archive deleted", "subscription", sub.ID, "err", err)
			return true
		}
		s.byID[sub.ID] = r
		s.notePluginLocked(sub, true)
		s.changedLocked(sub.SubscriberID)
		back = append(back, sub.SubscriberID)
		m.log.Info("wake subscription put back with the undo of an archive", "subscription", sub.ID, "subscriber", sub.SubscriberID,
			"target", sub.TargetID)
		return true
	})
	if len(back) > 0 {
		s.syncWatchLocked()
	}
	s.mu.Unlock()
	m.rewaitLocked(back)
}
