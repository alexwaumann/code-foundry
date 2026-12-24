package thread

import "strings"

// The app passes a worker's permission prompt up itself. A worker's prompt wakes its lead,
// and the lead answers it. When the lead's answer does not go through (its own tool call is
// refused) or it does not answer at all, the worker would stay blocked with nothing telling
// the user, since workers are not in the sidebar. So the daemon watches each worker's
// pending permission prompt (one per worker: the oldest, the one its status names) and
// passes it up to the lead's thread (PassUp with Auto) when:
//
//   - the lead was told of it by a wake and a turn that took that wake in has ended
//     (Thread.HandledThrough reached the wake's ordinal, handled.go), the prompt still
//     pending. A wake queued while the lead works and not read by that turn is not "told":
//     the turn it starts is; or
//   - the lead cannot take a turn: no wake about it is on the way (no subscription fired,
//     or its delivery ended without a send) and the lead is not in a turn, or its Claude
//     failed to start (wakebackoff.go holds its wakes). A lead in a turn without a wake on
//     the way (it is in `thread wait`, which prints the prompt) gets until that turn ends.
//
// No timer: each rule is checked when the worker's or the lead's row changes, when a wake
// is sent, and when the lead's wake queue empties. The daemon never answers the prompt; it
// only passes it up. Nested workers go one level, to the thread that created them: a
// worker's lead that has the prompt passed up to it shows it as its own permission prompt
// (the pass-up overlay), which is watched for its own lead by the same rules. An archived
// lead (its workers go with it) and a removed one (its workers are then in the sidebar)
// get nothing. The watches are in memory: a restart withdraws pass-ups, and the workers'
// prompts end with their processes.

// permWatch is a worker's pending permission prompt watched for its lead. Guarded by m.mu.
type permWatch struct {
	worker, lead, req string
	// told is the ordinal of the first wake about req sent to the lead; 0 until one is.
	told int64
	// fired: passed up (by the lead or the app), or on its way up.
	fired bool
}

// pendingPermissionLocked is the permission prompt rec waits on, the one its status names:
// its own (PendingRequestID while its Claude runs), or, for a lead, the oldest passed-up
// one it shows as its own; "" for none. Callers hold m.mu.
func (m *Manager) pendingPermissionLocked(rec *record) string {
	if rec.s.Removing || !rec.s.ArchivedAt.IsZero() || rec.s.Status != StatusNeedsAttention || !strings.HasPrefix(rec.s.StatusReason, "permission: ") {
		return ""
	}
	if rec.wait.passUp {
		p, ask := m.oldestPassUpLocked(rec), m.oldestAskLocked(rec)
		if p != nil && p.kind == PassUpPermission && (ask == nil || !ask.At.Before(p.at)) {
			return p.reqID
		}
		return ""
	}
	if rec.run == nil {
		return "" // its requests ended with its process
	}
	return rec.s.PendingRequestID
}

// backstopLocked is the commit hook: rec was just published. As a worker, its pending
// permission prompt is watched (a new one replaces the old); as a lead, its workers'
// watched prompts are checked against its new state. Callers hold m.mu.
func (m *Manager) backstopLocked(rec *record) {
	id := rec.s.ID
	if rec.s.CreatedBy != "" {
		req := m.pendingPermissionLocked(rec)
		switch w := m.permWatch[id]; {
		case req == "":
			delete(m.permWatch, id)
		case w == nil || w.req != req:
			if m.permWatch == nil {
				m.permWatch = map[string]*permWatch{}
			}
			w = &permWatch{worker: id, lead: rec.s.CreatedBy, req: req}
			m.permWatch[id] = w
			m.checkWatchLocked(w)
		}
	}
	m.checkLeadLocked(id)
}

// checkLeadLocked checks the watched prompts of lead's workers. Callers hold m.mu.
func (m *Manager) checkLeadLocked(lead string) {
	for _, w := range m.permWatch {
		if w.lead == lead {
			m.checkWatchLocked(w)
		}
	}
}

// noteToldLocked records that subscriber was just sent a wake (its item's ordinal) whose
// parts carry its workers' pending permission prompts. Callers hold m.mu.
func (m *Manager) noteToldLocked(subscriber string, parts []threadWakePart, ordinal int64) {
	for _, p := range parts {
		if p.d.pending == nil || p.d.pending.Kind != "permission" || p.t.CreatedBy != subscriber {
			continue
		}
		if w := m.permWatch[p.t.ID]; w != nil && w.lead == subscriber && w.req == p.d.pending.RequestID && w.told == 0 {
			w.told = ordinal
			m.checkWatchLocked(w)
		}
	}
}

// noteTold is noteToldLocked off m.mu.
func (m *Manager) noteTold(subscriber string, parts []threadWakePart, it Item) {
	if it.Ordinal == 0 {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	m.noteToldLocked(subscriber, parts, it.Ordinal)
}

// checkWatchLocked passes w's prompt up when backstopDue says so. Callers hold m.mu.
func (m *Manager) checkWatchLocked(w *permWatch) {
	if w.fired || m.closed {
		return
	}
	if m.passedLocked(w.worker, w.req) {
		w.fired = true // the lead passed it up itself
		return
	}
	l, ok := m.recs[w.lead]
	if !ok || l.s.Removing || !l.s.ArchivedAt.IsZero() {
		return
	}
	starting := l.reserved != nil || l.s.State == StateStarting
	why := backstopDue(w.told, leadNow{
		handled: l.s.HandledThrough, running: l.run != nil || starting, starting: starting,
		inTurn: l.run != nil && !idleNow(l.rawThread()), startFailed: l.startFails.count > 0,
		wakeOnWay: m.wakeOnWayLocked(w.lead),
	})
	if why == "" {
		return
	}
	w.fired = true
	watch := *w
	m.wg.Add(1)
	go func() {
		defer m.wg.Done()
		m.autoPassUp(watch, why)
	}()
}

// leadNow is what backstopDue reads of a lead.
type leadNow struct {
	// handled is its HandledThrough.
	handled int64
	// running: it has a Claude process, or one is starting.
	running, starting bool
	// inTurn: its Claude is on a turn (working, or waiting on a request of its own).
	inTurn bool
	// startFailed: its Claude failed to start last time (its wakes are held).
	startFailed bool
	// wakeOnWay: a wake to it is queued or being sent.
	wakeOnWay bool
}

// backstopDue is why a watched prompt goes up now, given the ordinal of the wake that told
// the lead of it (0: none yet) and the lead's state; "" while the lead may still answer it.
func backstopDue(told int64, l leadNow) string {
	switch {
	case told > 0 && l.handled >= told:
		return "the lead's turn that was told of it ended"
	case told > 0 && !l.running:
		return "the lead's process ended before it read the wake"
	case told > 0:
		return ""
	case !l.running && l.startFailed:
		return "the lead's Claude does not start"
	case l.starting, l.inTurn, l.wakeOnWay:
		return ""
	}
	return "no wake reaches the lead"
}

// wakeOnWayLocked reports whether a wake to lead is queued or being delivered. Callers
// hold m.mu.
func (m *Manager) wakeOnWayLocked(lead string) bool {
	s := m.subs
	if s == nil {
		return false
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.queues[lead] != nil
}

// autoPassUp passes w's prompt up to its lead for it. A refusal (answered meanwhile, the
// lead put away) is only logged.
func (m *Manager) autoPassUp(w permWatch, why string) {
	if m.ctx.Err() != nil {
		return
	}
	if _, err := m.passUp(m.ctx, w.lead, w.worker, w.req, true); err != nil {
		m.log.Info("permission prompt not passed up", "lead", w.lead, "worker", w.worker, "request", w.req, "why", why, "err", err)
		return
	}
	m.log.Info("permission prompt passed up by the app", "lead", w.lead, "worker", w.worker, "request", w.req, "why", why)
}
