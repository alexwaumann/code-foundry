package thread

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/alexwaumann/code-foundry/internal/refuse"
)

// A thread's process lifecycle. The user never starts or stops Claude: a message to a
// stopped thread starts it (Send, startStopped), and a thread idle at its prompt past
// its prompt cache expiry is stopped (stopIdle). Closing otherwise happens only on the
// way to something else: archive, snooze, remove, daemon stop. Settings changed while a
// thread is stopped go to the row, which the next spawn reads (claudeCommand).

// IdleCheckInterval is how often a running Manager looks for threads to stop at their
// cache expiry (Options.IdleCheckInterval's default).
const IdleCheckInterval = 30 * time.Second

// IdleGrace is how long a process stays up at least, whatever its cache says
// (Options.IdleGrace's default): a thread started without a prompt (an MCP check) or
// resumed long after its cache expired is not stopped at the next check.
const IdleGrace = 5 * time.Minute

// ReasonStartFailed is the StatusReason, with StatusError, of a thread whose Claude did
// not start (a message to a stopped thread, a handshake that never came).
const ReasonStartFailed = "did not start"

// errNotStopped: startStopped found the thread running, starting or closing (another
// caller got there first); the caller looks again.
var errNotStopped = errors.New("the thread is not stopped")

// errProcessGone: the runner a Store call was handed to is closing or has finished
// (r.call, onThreadCmd); the caller looks at the thread again and, for a message,
// starts it once the old process is gone.
var errProcessGone = refuse.Passing("%w: the thread's process is ending", ErrFailedPrecondition)

// reserve marks a stopped record STARTING before its process exists, so a concurrent
// start waits on reserved (lifecycle) instead of starting a second one. spawn's commit
// or the start's failure releases it. Callers hold m.mu.
func (rec *record) reserve() {
	rec.s.State = StateStarting
	rec.reserved = make(chan struct{})
}

// release ends a reservation (a no-op without one). Callers hold m.mu.
func (rec *record) release() {
	if rec.reserved != nil {
		close(rec.reserved)
		rec.reserved = nil
	}
}

// lifecycle reads where a thread's process is: live (a runner that is not closing),
// closing (a runner on its way out), reserved (a start before its runner exists: the
// channel closes when it resolves), or none of them (stopped).
func (m *Manager) lifecycle(id string) (live, closing *runner, reserved <-chan struct{}, s Thread, err error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	rec, err := m.record(id)
	if err != nil {
		return nil, nil, nil, Thread{}, err
	}
	switch {
	case rec.run != nil && rec.s.State == StateClosing:
		closing = rec.run
	case rec.run != nil:
		live = rec.run
	case rec.reserved != nil:
		reserved = rec.reserved
	}
	return live, closing, reserved, rec.s, nil
}

// liveOrStopped waits out a reserved start and returns the thread's live runner, or
// nil when it has none (stopped, or closing).
func (m *Manager) liveOrStopped(ctx context.Context, id string) (*runner, Thread, error) {
	for {
		live, _, reserved, s, err := m.lifecycle(id)
		if err != nil || reserved == nil {
			return live, s, err
		}
		select {
		case <-reserved:
		case <-ctx.Done():
			return nil, s, ctx.Err()
		}
	}
}

// updateStopped applies fn to a thread that has no live process (stopped, or closing:
// a closing process is never restarted) and commits it, persisted. It reports false,
// changing nothing, when the thread is live or a start is reserved: the caller looks
// again (liveOrStopped).
func (m *Manager) updateStopped(ctx context.Context, id string, fn func(*Thread)) (Thread, bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	rec, err := m.record(id)
	if err != nil {
		return Thread{}, false, err
	}
	if rec.reserved != nil || (rec.run != nil && rec.s.State != StateClosing) {
		return rec.s, false, nil
	}
	if err := m.changeLocked(ctx, rec, func(rec *record) { fn(&rec.s) }); err != nil {
		return Thread{}, false, err
	}
	return rec.s, true, nil
}

// waitDone waits for a closing runner to finish.
func waitDone(ctx context.Context, r *runner) error {
	select {
	case <-r.done:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

// startOpts says how startStopped starts a thread.
type startOpts struct {
	// first is the message Claude gets once it answered the handshake. Its item goes
	// into the timeline at once, and a failure to start is told there too (an error
	// item, status error) instead of failing the call. nil starts without a prompt.
	first *outgoing
	// revive, for a message, is who sent it: what it brings back (backToListLocked).
	revive *revive
	// move starts the thread for a Move (move.go): the destination's --add-dir list.
	move *moveJob
}

// startStopped starts claude for a stopped thread: it reserves the thread against a
// concurrent start, resumes its conversation (resumeLaunch) and spawns. With o.first it
// returns the user item, written before the spawn, and a start that fails becomes an
// error item ("Claude did not start: <reason>") and status error with a nil error; the
// thread stays stopped and the next message tries again. Without o.first a failure is
// the error (LastError has it too). errNotStopped when the thread is not stopped. A
// conversation whose transcript is gone is never started: ErrTranscriptMissing, with or
// without o.first, and nothing written (transcriptmissing.go). Nor is a resident turned
// off (residenthooks.go): its gate's refusal, nothing written.
func (m *Manager) startStopped(ctx context.Context, id string, o startOpts) (Item, error) {
	if err := m.refuseResidentOff(id); err != nil {
		return Item{}, err
	}
	m.mu.Lock()
	rec, err := m.record(id)
	switch {
	case err != nil:
		m.mu.Unlock()
		return Item{}, err
	case m.closed:
		m.mu.Unlock()
		return Item{}, ErrClosed
	case rec.run != nil || rec.reserved != nil || rec.s.State != StateDisconnected:
		m.mu.Unlock()
		return Item{}, errNotStopped
	case rec.s.setupUnfinished():
		err := setupRefusal(rec.s, "started")
		m.mu.Unlock()
		return Item{}, err // its checkouts may not exist, and nothing says what it was to run
	case o.move != nil && !rec.s.ArchivedAt.IsZero():
		m.mu.Unlock()
		return Item{}, errArchivedWhileMoving // archived during the move's naming: it never starts
	}
	prev := rec.s
	rec.reserve()
	var before *Thread // the status a failure before the timeline says so puts back
	if o.first != nil {
		before = &prev
		// A message starts a turn: the status the thread saved (a finished turn, a prompt
		// lost with its process, an interruption) is replaced at once, as a send to a live
		// thread does, so clients never count it as both working and waiting on the user.
		// Published with the start's own update below; a failed start sets error.
		rec.s.setStatus(StatusBusy, "working", m.opts.Now())
	}
	m.mu.Unlock()

	var log *threadLog
	if o.first != nil {
		if log, err = m.thread(ctx, id); err != nil {
			return Item{}, m.failStart(id, nil, before, err)
		}
	}
	// A conversation whose transcript is gone cannot continue: refused before anything
	// is made or written (transcriptmissing.go).
	l, lastErr, resumeNote, launchErr := m.resumeLaunch(prev)
	if errors.Is(launchErr, ErrTranscriptMissing) {
		m.refuseStart(id, prev)
		return Item{}, launchErr
	}
	l.move = o.move
	// A worktree a cleanup removed is made again first (recreate.go); clients see the
	// thread STARTING meanwhile.
	var notes []string
	var rw *recreatedWorktree
	if launchErr == nil {
		if rw, launchErr = m.ensureWorktree(ctx, prev); rw != nil {
			notes = append(notes, rw.note())
		}
	}
	var remade []madeWorktree // the other members' worktrees made again
	var replaced []string     // notes for members whose recorded checkout is gone
	if launchErr == nil {
		if remade, replaced, launchErr = m.ensureMembers(ctx, prev); len(remade) > 0 {
			notes = append(notes, remadeNote(remade, prev.Branch))
		}
		notes = append(notes, replaced...)
	}
	if launchErr == nil {
		launchErr = m.ensureCwd(ctx, prev)
	}
	if launchErr == nil && resumeNote != "" {
		notes = append(notes, resumeNote)
		m.log.Info("conversation not found; starting a new one", "thread", id, "claude_session_id", prev.ClaudeSessionID)
	}
	gone := m.unregisteredMembers(prev) // left out of the spawn (requireCheckouts)
	noteLog := log
	if noteLog == nil && (rw != nil || len(remade) > 0 || len(replaced) > 0 || len(gone) > 0) {
		// No message: the recreation is still told in the timeline.
		if noteLog, err = m.thread(ctx, id); err != nil {
			m.log.Warn("note the recreated worktree", "thread", id, "err", err)
		}
	}
	if noteLog != nil {
		w := itemWriter{log: noteLog, save: func(it Item) { m.saveItem(id, it) }}
		for _, note := range notes {
			w.add(Item{ID: "note-" + itemSuffix(), Kind: KindNote, Text: note})
		}
		for _, pid := range gone {
			// Once per project: the id is fixed, and a later start finds the note.
			if _, ok := noteLog.get(unregisteredNoteID(pid)); !ok {
				w.add(Item{ID: unregisteredNoteID(pid), Kind: KindNote, Text: unregisteredNote(pid)})
			}
		}
	}
	var it Item
	if log != nil {
		w := itemWriter{log: log, save: func(it Item) { m.saveItem(id, it) }}
		if pf := prev.PendingFirst; pf != nil && pf.ItemID == "" {
			// The first message a stop kept goes out first (firstprompt.go): its item too.
			po := pf.outgoing()
			if _, err := recordUser(w, po); err != nil {
				return Item{}, m.failStart(id, nil, before, err)
			}
			m.setPendingFirstItem(id, po.itemID)
		}
		if it, err = recordUser(w, o.first); err != nil {
			return Item{}, m.failStart(id, nil, before, err)
		}
	}
	if launchErr != nil {
		it = m.unsentStart(id, log, it)
		return it, m.failStart(id, log, nil, launchErr)
	}
	m.update(id, false, func(r *record) {
		r.s.LastError = lastErr
		if o.revive != nil {
			// Persisted by spawn's commit, or by failStart.
			m.backToListLocked(r, *o.revive)
		}
		if l.resume == "" {
			r.s.ClaudeSessionID = ""
			r.namingTried, r.namingMsg = r.s.namedForGood(), ""
			r.s.FreshStart = false // a reseed's fresh start is this one (reseed.go)
		}
		r.s.TranscriptMissing = false // resumed or fresh: there is a conversation again
		r.first = o.first
	})
	if err := m.spawn(ctx, id, l); errors.Is(err, ErrClosed) {
		// The daemon is stopping: not a failure to tell in the timeline, but the message
		// never went out.
		it = m.unsentStart(id, log, it)
		return it, m.failStart(id, nil, before, err)
	} else if err != nil {
		it = m.unsentStart(id, log, it)
		return it, m.failStart(id, log, nil, err)
	}
	if m.opts.WorktreeCreated != nil {
		// The project's on-worktree-create actions run again, as after Create.
		if rw != nil {
			m.opts.WorktreeCreated(id, rw.projectID, rw.path)
		}
		for _, w := range remade {
			m.opts.WorktreeCreated(id, w.projectID, w.path)
		}
	}
	return it, nil
}

// failStart ends a reserved start that did not spawn. With log (a message started it)
// the timeline says so and the status becomes error; the error is swallowed, since the
// message was accepted. Without, the error is returned and kept in LastError, and the
// status goes back to before's (the thread as it was before a message set it working),
// when there is one.
func (m *Manager) failStart(id string, log *threadLog, before *Thread, err error) error {
	msg := startFailure(id, err)
	if log != nil {
		w := itemWriter{log: log, save: func(it Item) { m.saveItem(id, it) }}
		w.add(Item{ID: "err-" + itemSuffix(), Kind: KindError, Text: msg})
		// The message's turn never ran: it ends here (turnclose.go).
		closeOpenTurn(w, m.opts.Now())
		m.log.Warn("thread failed to start", "thread", id, "err", err)
	}
	now := m.opts.Now()
	m.update(id, true, func(r *record) {
		r.release()
		r.first = nil
		r.s.State = StateDisconnected
		if log == nil {
			r.s.LastError = err.Error()
			if before != nil {
				r.s.Status, r.s.StatusReason, r.s.StatusChangedAt = before.Status, before.StatusReason, before.StatusChangedAt
			}
			return
		}
		r.s.DisconnectReason, r.s.LastError = ReasonSpawnFailed, msg
		r.s.setStatus(StatusError, ReasonStartFailed, now)
		r.noteStartFailed() // wakes back off (wakebackoff.go)
	})
	if log != nil {
		return nil
	}
	return err
}

// unsentStart marks it, the message a start that failed was to deliver, not sent
// (Unsent: a failed delivery, items.go): Claude never got it, so the user can Re-send
// or Cancel it (cancel.go), and `thread read` says so. Only that message: a PendingFirst
// written just before it stays on the row for the next start. It returns the item as
// marked; it as given when there is no log or no item.
func (m *Manager) unsentStart(id string, log *threadLog, it Item) Item {
	if log == nil || it.ID == "" {
		return it
	}
	w := itemWriter{log: log, save: func(it Item) { m.saveItem(id, it) }}
	if got, ok := w.markUnsent(it.ID); ok {
		return got
	}
	return it
}

// markUnsent marks item id not sent: a delivery that failed before Claude read it (a
// start that failed, a process that ended before its handshake). A queued one is left
// to its queue's rules (consume, closeUnfinished). Nothing for "".
func (w itemWriter) markUnsent(id string) (Item, bool) {
	if id == "" {
		return Item{}, false
	}
	return w.change(id, func(x *Item) {
		if !x.Queued {
			x.Unsent = true
		}
	})
}

// startFailure is the timeline's line for a start that failed: "Claude did not start:
// <reason>", without the store's own "thread <id>: " prefix.
func startFailure(id string, err error) string {
	return "Claude did not start: " + strings.TrimPrefix(err.Error(), "thread "+id+": ")
}

// itemSuffix is a unique tail for an item id the daemon makes outside a runner.
func itemSuffix() string {
	if u, err := newUUID(); err == nil {
		return u
	}
	return fmt.Sprint(time.Now().UnixNano())
}

// recordUser writes o's user item into the timeline under a new id, which o keeps:
// sendMessage then delivers it without a second item. One written already stays.
func recordUser(w itemWriter, o *outgoing) (Item, error) {
	if o.itemID != "" {
		it, _ := w.log.get(o.itemID) // written during the setup (sendToSetup)
		return it, nil
	}
	id, err := newUUID()
	if err != nil {
		return Item{}, err
	}
	o.itemID = id
	return w.add(userItem(id, o)), nil
}

func userItem(id string, o *outgoing) Item {
	shown := attachmentPaths(o.attachments)
	if o.shown != nil {
		shown = o.shown
	}
	return Item{ID: id, Kind: KindUserMessage, Text: o.text, Attachments: shown, ComposerText: o.composer,
		Origin: o.origin, WakeTitle: o.wakeTitle, WakeJSON: o.wakeJSON, ResumeNote: o.note, SentBy: o.by,
		SenderRelation: o.relation, Reply: o.reply}
}

// resumeLaunch is how a stopped thread starts again: claude --resume of its
// conversation when the transcript is there; a new conversation after a reseed, or with
// why in lastErr when no message was ever sent. A saved conversation whose transcript is
// gone is ErrTranscriptMissing (transcriptmissing.go), but for a resident thread, which
// starts a new one with note for the timeline (Claude remembers nothing of it).
// startStopped checks the cwd afterwards, once it made a worktree a cleanup removed.
func (m *Manager) resumeLaunch(prev Thread) (l launch, lastErr, note string, err error) {
	if prev.FreshStart {
		// A reseed asked for a new conversation (reseed.go).
		l.newID, err = newUUID()
		return l, "", "", err
	}
	if prev.ClaudeSessionID != "" {
		if _, ok := m.opts.Paths.transcriptPath(prev.WorktreePath, prev.ClaudeSessionID); ok {
			return launch{resume: prev.ClaudeSessionID}, "", "", nil
		}
		if prev.needsTranscript() {
			return launch{}, "", "", ErrTranscriptMissing
		}
		lastErr = "transcript of " + prev.ClaudeSessionID + " not found; started a new conversation"
		note = "Started a new conversation: the previous one's transcript is gone, so Claude does not remember this thread's earlier messages."
	} else {
		lastErr = "no saved conversation to resume (no message was sent); started a new conversation"
	}
	if l.newID, err = newUUID(); err != nil {
		return launch{}, "", "", err
	}
	return l, lastErr, note, nil
}

// running returns a thread's runner once Claude answered its handshake, starting a
// stopped thread without a prompt (McpStatus with refresh, McpReconnect); IdleGrace then
// keeps the process up a while. One start at most: a process that ends before its
// handshake is an error.
func (m *Manager) running(ctx context.Context, id string) (*runner, error) {
	// A start without a prompt crosses the resident gate just like a Send.
	// A reset must not slip in before startStopped reserves the thread.
	log, err := m.thread(ctx, id)
	if err != nil {
		return nil, err
	}
	if !log.writes.TryRLock() {
		return nil, refuse.Passing("%w: resident reset in progress", ErrFailedPrecondition)
	}
	defer log.writes.RUnlock()
	started := false
	for {
		live, closing, reserved, s, err := m.lifecycle(id)
		switch {
		case err != nil:
			return nil, err
		case live != nil:
			select {
			case <-live.ready:
				return live, nil
			case <-live.done:
			case <-ctx.Done():
				return nil, ctx.Err()
			}
		case closing != nil:
			if err := waitDone(ctx, closing); err != nil {
				return nil, err
			}
		case reserved != nil:
			select {
			case <-reserved:
			case <-ctx.Done():
				return nil, ctx.Err()
			}
		case started:
			// In doubt it may pass: a start that ended early often goes the next time.
			return nil, refuse.Passing("%w: Claude did not start: %s", ErrFailedPrecondition, cmp.Or(s.LastError, "it ended before answering"))
		default:
			if _, err := m.startStopped(ctx, id, startOpts{}); err != nil && !errors.Is(err, errNotStopped) {
				return nil, err
			} else if err == nil {
				m.log.Info("started thread without a prompt", "thread", id)
				started = true
			}
		}
	}
}

// idleCheck asks a runner whether its process may stop at now; done, when not nil, gets
// the answer (tests). Non-blocking: a check already queued answers for this one.
type idleCheck struct {
	now  time.Time
	done chan<- string
}

// requestIdleCheck hands the runner a check without waiting.
func (r *runner) requestIdleCheck(c idleCheck) bool {
	select {
	case r.idleReq <- c:
		return true
	default:
		return false
	}
}

// stopIdle asks every connected thread's runner to stop if it has been idle past its
// prompt cache expiry (runner.onIdleCheck decides, on its goroutine). New runs it every
// Options.IdleCheckInterval; threads overdue at startup have no process anyway.
func (m *Manager) stopIdle() {
	now := m.opts.Now()
	m.mu.Lock()
	var runners []*runner
	for _, rec := range m.recs {
		if rec.run != nil && rec.s.State == StateConnected {
			runners = append(runners, rec.run)
		}
	}
	m.mu.Unlock()
	for _, r := range runners {
		r.requestIdleCheck(idleCheck{now: now})
	}
}

// stopIdleLoop runs stopIdle on every tick until Shutdown cancels m.ctx. Like the
// snooze wake it compares wall-clock times, so a Mac that slept stops overdue threads
// at the first tick after it wakes.
func (m *Manager) stopIdleLoop(tick <-chan time.Time) {
	for {
		select {
		case <-m.ctx.Done():
			return
		case <-tick:
			m.stopIdle()
		}
	}
}

// cacheTTLNow is the TTL in effect.
func (m *Manager) cacheTTLNow() time.Duration {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.cacheTTLLocked()
}

// onIdleCheck stops the process gracefully (beginClose, disconnect reason ReasonIdle)
// when nothing holds it (idleHold), and tells c.done the hold ("" when it stopped).
func (r *runner) onIdleCheck(c idleCheck) {
	r.takeCdReq() // a move queued just now holds it (messageOnItsWay)
	hold := r.idleHold(c.now)
	if hold == "" {
		r.log().info("stopping idle thread at its prompt cache expiry", "idle", c.now.Sub(r.lastActive()).Round(time.Second).String())
		r.disconnectAs = ReasonIdle
		r.beginClose()
	}
	if c.done != nil {
		c.done <- hold
	}
}

// lastActive is when the thread last did something: the stream's last event or send,
// or the row's last activity when that is later (the runner's activity starts at spawn).
func (r *runner) lastActive() time.Time {
	s, _ := r.m.Snapshot().Thread(r.id)
	if s.LastActivityAt.After(r.activity) {
		return s.LastActivityAt
	}
	return r.activity
}

// idleInputs is what an idle stop depends on, read by the runner (idleHold).
type idleInputs struct {
	now                 time.Time
	closing, starting   bool // a close or a (re)start is under way
	messageOnItsWay     bool // the first prompt, one queued behind the handshake, one held by an effort restart
	effortChange        bool // a wanted effort the running process does not have
	pendingRequest      bool
	atPrompt            bool
	unfinishedItem      bool
	backgroundWork      bool // the thread's own background agents and shells
	startedAt           time.Time
	cacheExpiresAt      time.Time // zero without a result
	lastActive          time.Time
	cacheTTL, idleGrace time.Duration
}

// idleHoldOf says what keeps a process up, "" when nothing does: it is closing or
// (re)starting, a message is on its way, an effort change waits, a request waits on the
// user, Claude is not idle at its prompt, background work runs, an item is unfinished,
// the process is younger than the grace, or the prompt cache has not expired (a thread
// without a result counts from its last activity). Viewers do not matter.
func idleHoldOf(in idleInputs) string {
	switch {
	case in.closing:
		return "closing"
	case in.starting:
		return "starting"
	case in.messageOnItsWay:
		return "message on its way"
	case in.effortChange:
		return "effort change"
	case in.pendingRequest:
		return "pending request"
	case !in.atPrompt:
		return "busy"
	case in.backgroundWork: // before its call, which stays unfinished while it runs
		return "background work"
	case in.unfinishedItem:
		return "unfinished item"
	case in.now.Sub(in.startedAt) < in.idleGrace:
		return "grace"
	}
	exp := in.cacheExpiresAt
	if exp.IsZero() {
		exp = in.lastActive.Add(in.cacheTTL)
	}
	if in.now.Before(exp) {
		return "cache warm"
	}
	return ""
}

// idleHold is idleHoldOf for this runner at now (run goroutine only).
func (r *runner) idleHold(now time.Time) string {
	return idleHoldOf(r.idleInputs(now))
}

// idleInputs are what an idle stop (and a reseed's: reseed.go) depends on for this
// runner at now (run goroutine only).
func (r *runner) idleInputs(now time.Time) idleInputs {
	st := r.st
	s, _ := r.m.Snapshot().Thread(r.id)
	// A queued move or Run in counts too, and a move being placed or named (PendingMove:
	// it is about to queue, so a stop now would only fail it).
	onItsWay := st.first != nil || len(st.queued) > 0 || len(st.held) > 0 || r.pendingCd != nil || s.PendingMove != nil
	return idleInputs{
		now:             now,
		closing:         r.closing || r.finished,
		starting:        !st.initialized || st.restart != restartNone,
		messageOnItsWay: onItsWay,
		effortChange:    st.wantEffort != st.effort,
		pendingRequest:  len(st.pending) > 0 || len(st.sd.pending) > 0,
		atPrompt:        st.sd.AtPrompt(),
		unfinishedItem:  len(st.log.unfinished()) > 0,
		backgroundWork:  r.bgShells.count() > 0 || r.wakePending || s.BackgroundWork(), // wakePending: Claude's turn for a background end is due (wake.go)
		startedAt:       r.startedAt,
		cacheExpiresAt:  s.CacheExpiresAt,
		lastActive:      r.lastActive(),
		cacheTTL:        r.m.cacheTTLNow(),
		idleGrace:       r.m.opts.IdleGrace,
	}
}
