package thread

import (
	"context"
	"fmt"
	"maps"
	"strconv"
	"time"
)

// A message sent to a thread during its setup waits on the row (Setup.Queued). When the
// setup ends without Claude, nothing reads it, so its sender, when that is a thread, is
// woken and told:
//
//   - a setup that failed, was cancelled or was lost with the daemon keeps the message for
//     a retry. A subscription that waits for the message's turn (subRec.through: a wanted
//     reply's, a renewed --notify one's, a pr.task forward's) fires now, since no turn will
//     come by itself, and stays, so the turn still wakes the sender should the setup be
//     tried again (waitsThroughSetup);
//   - an archive, a removal or a discard ends the message's way: the reply-waits and, for a
//     removal, every subscription say so as for any thread;
//   - a sender none of these reach (reply none, mostly) gets one wake of its own
//     (tellUnreadLocked).
//
// The user, the composer's or a plain CLI's, needs none: the thread itself says what
// happened, its message is in the timeline, and a discard gives it back. A wanted reply
// without a reply-wait is `thread send --wait`'s: that call sees the thread settle.

// unreadBy counts the messages of thread by's that t's setup left unread.
func (t Thread) unreadBy(by string) int {
	if by == "" || !t.SetupStopped() {
		return 0
	}
	n := 0
	for _, q := range t.Setup.Queued {
		if q.By == by {
			n++
		}
	}
	return n
}

// unreadSentence is what a wake to thread by about t adds when t's setup stopped before it
// read by's messages; "" when none waits.
func unreadSentence(t Thread, by string) string {
	n := t.unreadBy(by)
	if n == 0 {
		return ""
	}
	what, goes := "your message: it waits", "goes"
	if n > 1 {
		what, goes = "your "+strconv.Itoa(n)+" messages: they wait", "go"
	}
	return fmt.Sprintf("It has not read %s, and %s if its setup is tried again (code-foundry thread setup retry %s).", what, goes, t.ID)
}

// waitsThroughSetup reports whether r, a one-shot that fired about t, stays for the turn it
// waits for: t's setup stopped with the message unread, and a retry delivers it.
func (r *subRec) waitsThroughSetup(t Thread) bool {
	return t.SetupStopped() && (r.through > 0 || r.s.ReplyWait()) && t.unreadBy(r.s.SubscriberID) > 0
}

// setupEndHeardLocked are the senders of t's unread messages that a subscription tells of
// t's stopped setup. Callers hold m.mu.
func (m *Manager) setupEndHeardLocked(t Thread) map[string]bool {
	heard := map[string]bool{}
	if m.subs == nil {
		return heard
	}
	m.subs.mu.Lock()
	defer m.subs.mu.Unlock()
	for _, r := range m.subs.byID {
		if r.s.TargetKind == TargetThread && r.s.TargetID == t.ID && r.snooze == nil && r.meets(t) {
			heard[r.s.SubscriberID] = true
		}
	}
	return heard
}

// tellSetupStoppedLocked tells the senders of rec's unread messages that its setup failed
// or was cancelled. Call it before the commit that says so, whose subscriptions tell the
// others. Callers hold m.mu.
func (m *Manager) tellSetupStoppedLocked(rec *record) {
	t := rec.s
	if t.Removing {
		return // the removal tells them
	}
	told := m.setupEndHeardLocked(t)
	for _, q := range t.Setup.Queued {
		if q.Reply == ReplyWanted {
			told[q.By] = true // its reply-wait tells it, or its --wait sees the thread settle
		}
	}
	m.tellUnreadLocked(t, "", told, func(sender string, at time.Time) Message {
		sub := Subscription{SubscriberID: sender, Condition: CondSettled}
		return threadWake(sub, t, at, wakeDetail{})
	})
}

// tellSetupArchivedLocked is tellSetupStoppedLocked for a setup an archive ended, once its
// reply-waits were told (replyArchivedLocked). Callers hold m.mu.
func (m *Manager) tellSetupArchivedLocked(rec *record) {
	t := rec.s
	told := maps.Clone(rec.archiveTold)
	if told == nil {
		told = map[string]bool{}
	}
	m.tellUnreadLocked(t, rec.archivedBy, told, func(_ string, at time.Time) Message {
		return wakeMessage("Thread "+wakeWho(t)+" was archived before it read your message.", archivedPayload(Subscription{}, t, at))
	})
}

// tellSetupRemovedLocked tells every sender of t's unread messages that t is gone, through
// its subscriptions (fireRemovedLocked) or else by itself. Callers hold m.mu.
func (m *Manager) tellSetupRemovedLocked(t Thread, tomb RemovedThread) {
	told := m.fireRemovedLocked(tomb)
	if t.Setup == nil {
		return
	}
	m.tellUnreadLocked(t, "", told, func(_ string, at time.Time) Message {
		return wakeMessage("Thread "+tomb.Label()+" was removed before it read your message.", removedPayload(Subscription{}, tomb, at))
	})
}

// tellUnreadLocked sends build's wake, once, to each thread with a message among those t's
// setup left unread, except by (it did this itself), those told already, and those that
// are put away or going: a wake must not start them. Callers hold m.mu.
func (m *Manager) tellUnreadLocked(t Thread, by string, told map[string]bool, build func(sender string, at time.Time) Message) {
	if m.subs == nil || m.closed {
		return
	}
	now := m.opts.Now().Round(0).Truncate(time.Millisecond)
	for _, q := range t.Setup.Queued {
		sender := q.By
		rec, ok := m.recs[sender]
		if sender == by || sender == t.ID || !ok || told[sender] || rec.archiving || rec.s.Removing || !rec.s.ArchivedAt.IsZero() {
			continue
		}
		told[sender] = true
		msg := build(sender, now)
		if rec.s.Kind != KindResident {
			msg = withReplyNote(msg)
		}
		m.subs.mu.Lock()
		if m.subs.allowLocked(sender, now, m.opts.WakeLimit) {
			// An id of its own: a held queue keeps only a subscription's latest wake.
			m.enqueueLocked(sender, delivery{sub: "unread-" + t.ID, queued: m.opts.batchClock.Now(), slot: now,
				msg: func(context.Context) Message { return msg }})
			m.log.Info("telling a sender its message was not read: the setup ended", "thread", sender, "target", t.ID)
		} else {
			m.log.Warn("wake dropped: the subscriber reached the wake limit", "thread", sender, "target", t.ID, "limit", m.opts.WakeLimit)
		}
		m.subs.mu.Unlock()
	}
}

// rearmQueuedLocked gives the reply-waits on t, loaded without their message's ordinal
// (subRec.through is in memory), the ordinal of their sender's last message waiting on t's
// row: the turn of an earlier one is not its answer. Callers hold m.mu and m.subs.mu.
func (m *Manager) rearmQueuedLocked(t Thread) {
	m.tmu.Lock()
	log := m.threads[t.ID]
	m.tmu.Unlock()
	if log == nil || t.Setup == nil {
		return
	}
	for _, r := range m.subs.byID {
		if r.s.TargetKind != TargetThread || r.s.TargetID != t.ID || !r.s.ReplyWait() {
			continue
		}
		for _, q := range t.Setup.Queued {
			if it, ok := log.get(q.ItemID); ok && q.By == r.s.SubscriberID && q.Reply == ReplyWanted {
				r.through = max(r.through, it.Ordinal)
			}
		}
	}
}
