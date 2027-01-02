package thread

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/alexwaumann/code-foundry/internal/refuse"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
)

// Archive archives or unarchives a thread.
//
// Archiving first archives the threads below it (ArchiveCascade: every live thread its
// creator chain leads to): their closes begin together, then each is archived in tree
// order, past one that fails (logged, and named in the *CascadeError returned with the
// thread); then the thread itself, then any hidden thread created below it meanwhile (its
// creator was still running). Unarchiving only clears ArchivedAt, of this thread alone:
// the thread stays disconnected until a message starts it. A thread (AskedBy) may
// unarchive only a thread it created (holds.go).
func (m *Manager) Archive(ctx context.Context, id string, archived bool) (Thread, error) {
	return m.archive(ctx, id, archived, nil)
}

// archive is Archive. closing, set by a turn's end (finishPutAway), is the process that
// end began closing: the thread's own close then only waits for it, and comes before the
// cascade, so a message that started the thread again (closeAway) finds the threads below
// it untouched.
func (m *Manager) archive(ctx context.Context, id string, archived bool, closing *runner) (Thread, error) {
	if !archived {
		return m.unarchive(ctx, id)
	}
	if _, err := m.Get(ctx, id); err != nil {
		return Thread{}, err
	}
	if err := m.refuseResident(id, "archived"); err != nil {
		return Thread{}, err
	}
	if closing != nil {
		if err := m.closeAway(ctx, id, closing); err != nil {
			return Thread{}, err
		}
	}
	by := askedBy(ctx)
	tried := map[string]bool{}
	var failed []CascadeFailure
	cascaded := 0
	cascade := func() {
		targets := m.cascadeTargets(id, tried)
		// Their closes begin together (each may wait CloseTimeout for its process),
		// after what each was before any of them closed is read; the archives then
		// commit in tree order.
		was := make([]bool, len(targets))
		for i, t := range targets {
			tried[t.ID] = true
			was[i], _ = m.interrupted(t.ID) // gone meanwhile: archiveFrom says so
			m.unwatchForArchive(t.ID, by)   // before its close: its settle must wake no one
			m.markPuttingAway(t.ID, was[i], ReasonArchived)
		}
		for _, t := range targets {
			m.requestClose(t.ID)
		}
		for i, t := range targets {
			_, changed, err := m.archiveFrom(ctx, t.ID, was[i], nil)
			if err != nil {
				m.log.Warn("archive a hidden thread with the thread above it", "thread", t.ID, "root", id, "err", err)
				failed = append(failed, CascadeFailure{ID: t.ID, Err: err})
				continue
			}
			if changed {
				cascaded++
				m.log.Info("archived thread with the thread above it", "thread", t.ID, "root", id, "depth", t.Depth)
			}
		}
	}
	cascade()
	s, changed, err := m.archiveOne(ctx, id, by, closing)
	if err != nil {
		return Thread{}, err
	}
	if s.ID == "" {
		return Thread{}, m.notFound(id) // its create failed: there never was such a thread
	}
	cascade() // created below it while the others were archived
	if changed || cascaded > 0 {
		m.log.Info("archived thread", "thread", id, "cascaded", cascaded, "cascade_failed", len(failed))
	}
	if cur, err := m.Get(ctx, id); err == nil {
		s = cur // the cascade may have moved its waiting overlay
	}
	if len(failed) > 0 {
		return s, &CascadeError{ID: id, Failed: failed}
	}
	return s, nil
}

// unarchive is Archive(false). A way back of an archive's undo (UndoingArchive) unarchives
// only while the thread is still archived with the ArchivedAt that archive set, and puts back
// what it took with it (archive_undo.go).
func (m *Manager) unarchive(ctx context.Context, id string) (Thread, error) {
	m.mu.Lock()
	rec, err := m.record(id)
	if err != nil {
		m.mu.Unlock()
		return Thread{}, err
	}
	if err := m.refuseHeldLocked(rec, askedBy(ctx), true, false, "unarchive"); err != nil {
		m.mu.Unlock()
		return Thread{}, err
	}
	a, undoing := UndoingArchiveIn(ctx, id)
	if undoing {
		if w, why := StandsArchived(rec.s, true, a); w != undo.AsLeft {
			m.mu.Unlock()
			return Thread{}, fmt.Errorf("%w: %s", undo.ErrMoved, cmp.Or(why, "it is not archived"))
		}
	}
	m.dropPutAwayLocked(rec, "the thread was unarchived")
	changed := m.unarchiveLocked(rec)
	var event *ReminderEvent
	if undoing {
		var back bool
		back, event = m.putBackLocked(rec, a)
		changed = changed || back
	}
	if changed {
		m.commitLocked(rec, true)
	}
	if undoing {
		m.putBackSubscriptionsLocked(a.Subscriptions)
	}
	s := rec.s
	m.mu.Unlock()
	if !undoing || a.Reminder == nil {
		return s, nil
	}
	if event != nil {
		ev := EventSnooze{PullRequest: event.PullRequest, Condition: event.Condition, Plugin: event.Plugin, Args: event.Args}
		if _, err := m.SnoozeUntilEvent(ctx, id, ev); err != nil {
			// It could not be set up again: the thread stays in the list. One that happened
			// meanwhile, or can no longer happen, wakes it as the event would have.
			m.log.Info("the snooze until an event an archive ended is not put back", "thread", id, "err", err)
			if past := (eventPastError{}); errors.As(err, &past) {
				if err := m.setSnoozeEnded(ctx, id, true); err != nil {
					m.log.Warn("mark snooze ended on a thread an undo put back", "thread", id, "err", err)
				}
			}
		}
	} else if a.Reminder.Until != 0 && !fromMillis(a.Reminder.Until).After(m.opts.Now()) {
		m.wakeSnoozed() // its time passed meanwhile: it wakes as it would have
	}
	return m.Get(ctx, id)
}

// cascadeTargets are the threads archiving id takes with it now (ArchiveCascade): not
// archived, not being removed, not in skip.
func (m *Manager) cascadeTargets(id string, skip map[string]bool) []Thread {
	var out []Thread
	for _, t := range ArchiveCascade(m.Snapshot().Threads, id) {
		if t.ArchivedAt.IsZero() && !t.Removing && !skip[t.ID] {
			out = append(out, t)
		}
	}
	return out
}

// CascadeFailure is one hidden thread an archive could not take with it.
type CascadeFailure struct {
	ID  string
	Err error
}

// CascadeError is Archive's (or Remove's) error when the thread was archived (removed)
// but some of the hidden threads below it were not. It is an ErrFailedPrecondition.
type CascadeError struct {
	ID     string // the thread archived or removed
	Failed []CascadeFailure
	Verb   string // "archived" (the default for "") or "removed"
}

func (e *CascadeError) Error() string {
	parts := make([]string, len(e.Failed))
	for i, f := range e.Failed {
		parts[i] = f.ID + ": " + f.Err.Error()
	}
	what := "1 hidden thread below it was"
	if len(e.Failed) != 1 {
		what = fmt.Sprintf("%d hidden threads below it were", len(e.Failed))
	}
	verb := e.Verb
	if verb == "" {
		verb = "archived"
	}
	return fmt.Sprintf("%s thread %s, but %s not %s: %s", verb, e.ID, what, verb, strings.Join(parts, "; "))
}

// Unwrap makes a CascadeError an ErrFailedPrecondition.
func (e *CascadeError) Unwrap() error { return ErrFailedPrecondition }

// archiveOne archives one thread, and reports whether anything changed.
//
// It forgets the thread's wake subscriptions and the wakes about it first
// (unwatchForArchive), closes the thread like Close (a no-op when it is disconnected),
// kills and removes its shells and stops what it left running in its worktree like
// Remove, then, under m.mu, unpins and unsnoozes it, clears a "snooze ended" status
// (clearSnoozeEnded), and stamps
// ArchivedAt unless it already has one (a second archive keeps the first time). A turn
// the close cut off leaves the thread idle ReasonArchived instead of error
// ReasonInterrupted. A start that wins the race between the close and that last
// step makes it fail rather than archive a live thread.
func (m *Manager) archiveOne(ctx context.Context, id, by string, closing *runner) (Thread, bool, error) {
	wasInterrupted, err := m.interrupted(id)
	if err != nil {
		return Thread{}, false, err
	}
	m.unwatchForArchive(id, by) // before the close: its settle must wake no one
	m.markPuttingAway(id, wasInterrupted, ReasonArchived)
	return m.archiveFrom(ctx, id, wasInterrupted, closing)
}

// archiveFrom is archiveOne with whether the thread was interrupted before its close
// began (interrupted) read already, and its wakes forgotten (unwatchForArchive).
func (m *Manager) archiveFrom(ctx context.Context, id string, wasInterrupted bool, closing *runner) (_ Thread, _ bool, err error) {
	defer func() { m.endPuttingAway(id, err != nil); m.endArchiving(id, err != nil) }() // after m.mu's unlock below
	// A setup under way ends first, either way: then there is a process to close, or none.
	if err := m.endSetupToArchive(ctx, id); err != nil {
		return Thread{}, false, err
	}
	if _, ok := m.Snapshot().Thread(id); !ok && m.createFailed(id) {
		return Thread{}, false, nil // nothing to archive, and no failure of the archive's
	}
	if err := m.closeAway(ctx, id, closing); err != nil {
		return Thread{}, false, err
	}
	if err := m.removeShells(ctx, id, ShellsArchived); err != nil {
		return Thread{}, false, err
	}
	m.stopStrays(ctx, id) // what its Bash calls left running in its worktree (strays.go)
	m.mu.Lock()
	defer m.mu.Unlock()
	rec, err := m.record(id)
	if err != nil {
		return Thread{}, false, err
	}
	if rec.run != nil || rec.s.State != StateDisconnected {
		return Thread{}, false, refuse.Passing("%w: thread %s was started while being archived", ErrFailedPrecondition, id)
	}
	pinned, reminder := rec.s.Pinned, ReminderOf(rec.s) // what the undo puts back
	// The close cut off a turn (or a pending request): the archive stopped it, not a
	// failure, so it reads idle "archived" rather than error "interrupted".
	stopped := !wasInterrupted && putAwayStatus(&rec.s, ReasonArchived, m.opts.Now())
	unsnoozed := m.unsnoozeLocked(rec) // archive and snooze are exclusive
	woke := clearSnoozeEnded(&rec.s, m.opts.Now())
	if !rec.s.ArchivedAt.IsZero() && !rec.s.Pinned && !unsnoozed && !stopped && !woke {
		return rec.s, false, nil
	}
	newly := rec.s.ArchivedAt.IsZero()
	var parts []undo.Part
	if newly {
		rec.s.ArchivedAt = m.opts.Now()
		if undo.From(ctx) != nil {
			parts = []undo.Part{archivedPart(rec, pinned, reminder, stopped)}
		}
	}
	rec.s.Pinned = false
	// An archive its call can undo holds its worktrees until the undo ends (FinishArchived).
	held := m.commitPartsLocked(ctx, rec, true, parts)
	if newly && !held && m.opts.Archived != nil {
		m.opts.Archived(rec.s) // its worktrees nobody else has go (the daemon's cleanupArchived)
	}
	return rec.s, true, nil
}

// requestClose begins closing thread id's process, if it runs, without waiting
// (Close waits).
func (m *Manager) requestClose(id string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if rec, ok := m.recs[id]; ok && rec.run != nil {
		rec.run.requestClose()
	}
}

// interrupted reports whether thread id's status is already error "interrupted" (a
// process that ended mid-turn before the archive).
func (m *Manager) interrupted(id string) (bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	rec, err := m.record(id)
	if err != nil {
		return false, err
	}
	return rec.s.Status == StatusError && rec.s.StatusReason == ReasonInterrupted, nil
}

// unarchiveLocked clears rec's ArchivedAt and reports whether it was set, so the
// caller commits. Pin(true) and Send unarchive implicitly: a thread the user
// works with again belongs in the main list (a thread may do it only to a thread it
// created, holds.go). Callers hold m.mu.
func (m *Manager) unarchiveLocked(rec *record) bool {
	if rec.s.ArchivedAt.IsZero() {
		return false
	}
	rec.s.ArchivedAt = time.Time{}
	rec.s.ReturnedAt = m.opts.Now().Round(0).Truncate(time.Millisecond) // auto-tidy's clock restarts
	return true
}

// backToList is backToListLocked (holds.go: what a message from rv brings back) for a
// caller without m.mu (Send), committing and publishing when anything changed.
func (m *Manager) backToList(id string, rv revive) {
	m.mu.Lock()
	defer m.mu.Unlock()
	rec, ok := m.recs[id]
	if !ok {
		return
	}
	if m.backToListLocked(rec, rv) {
		m.commitLocked(rec, true)
	}
}
