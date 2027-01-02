package thread

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/alexwaumann/code-foundry/internal/claudestream"
	"github.com/alexwaumann/code-foundry/internal/refuse"
)

// Store methods for a thread's conversation (Send, Respond, Interrupt, SetModel,
// SetPermissionMode). Items and WatchItems are in items.go. A message to a stopped
// thread starts it (lifecycle.go); settings changed while it is stopped go to its row.

// call runs cmd on the runner's goroutine. errProcessGone when the runner finished
// before taking it.
func (r *runner) call(ctx context.Context, cmd threadCmd) (Item, error) {
	rep, err := r.exchange(ctx, cmd)
	if err != nil {
		return Item{}, err
	}
	return rep.item, rep.err
}

// exchange is call for a command whose answer is more than an item.
func (r *runner) exchange(ctx context.Context, cmd threadCmd) (threadReply, error) {
	cmd.ctx, cmd.reply = ctx, make(chan threadReply, 1)
	select {
	case r.st.cmds <- cmd:
	case <-r.done:
		return threadReply{}, errProcessGone
	case <-ctx.Done():
		return threadReply{}, ctx.Err()
	}
	select {
	case rep := <-cmd.reply:
		return rep, nil
	case <-ctx.Done():
		return threadReply{}, ctx.Err()
	}
}

// Send implements Store. A thread that is not running starts with the message as its
// first prompt (startStopped): the item is written at once, and a start that fails is
// told in the timeline, not by an error, unless its transcript is gone
// (ErrTranscriptMissing: nothing is written). A message to a starting thread waits for the
// handshake behind the first prompt (queue); one to a closing thread waits for the exit,
// then starts it; one to a thread in setup goes on its row (sendToSetup). The user's
// message unarchives and unsnoozes the thread; another thread's message, or a wake, leaves
// a snooze as it is, and is refused on an archived thread unless that thread created it
// (holds.go). A thread's message to a thread whose --notify
// subscription to it ended subscribes it again (renotify, subscriptions_until.go): one that
// wants a reply, or one that answers the receiver's open thread ask (answersAsk).
//
// A message from another thread carries a reply mark (replies.go): without one it is
// refused; with one its item records it, the receiver is told what it asks, and the
// sender keeps a note of it and, for a wanted reply, a wake for the answer.
func (m *Manager) Send(ctx context.Context, id string, msg Message) (Item, error) {
	if err := checkReply(id, msg); err != nil {
		return Item{}, err
	}
	if _, ok := msg.fromThread(id); !ok {
		msg.Reply = "" // the user's own message, a wake, a thread's to itself: no mark
	}
	msg.answersAsk = m.answersAsk(id, msg.ByThreadID) // before noteLeadSent marks it answered
	it, err := m.send(ctx, id, msg)
	if err == nil {
		m.noteLeadSent(id, msg.ByThreadID) // its lead answered its ask (passup.go)
		m.afterSend(ctx, id, msg, it)
	}
	return it, err
}

// afterSend is Send's work once msg was delivered as it: the sender's --notify renewal
// and the reply bookkeeping. The receiver may have ended the turn that read the message
// already (a short turn), and then the renewal fires at once and ends; so whether the
// sender's own worker's answer reaches it is what renotify found, not a later look at
// the subscriptions, which would add a reply-wait and wake the sender twice.
//
// The message is out, so this is the store's to finish, not the caller's: a caller whose
// deadline passed, or who left, would otherwise lose the note or the wake it asked for.
func (m *Manager) afterSend(ctx context.Context, id string, msg Message, it Item) {
	ctx, cancel := context.WithCancel(context.WithoutCancel(ctx))
	defer cancel()
	defer context.AfterFunc(m.ctx, cancel)() // Shutdown ends it
	notified := false
	// No reply wanted: no wake for the turn that reads it, unless the message answers the
	// receiver's open question to the sender. The receiver may have ended its turn to wait
	// for that answer, which ended the sender's --notify as a finish; the turn the answer
	// starts is the one the sender is waiting for.
	if msg.Reply != ReplyNone || msg.answersAsk {
		notified = m.renotify(ctx, id, msg, it)
	}
	m.afterThreadSend(ctx, id, msg, it, notified)
}

func (m *Manager) send(ctx context.Context, id string, msg Message) (Item, error) {
	log, err := m.thread(ctx, id)
	if err != nil {
		return Item{}, err
	}
	if !log.writes.TryRLock() {
		return Item{}, refuse.Passing("%w: resident reset in progress", ErrFailedPrecondition)
	}
	defer log.writes.RUnlock()
	// A resident turned off takes nothing, a wake included: nothing written, nothing started.
	if err := m.refuseResidentOff(id); err != nil {
		return Item{}, err
	}
	rv := msg.sender()
	if err := m.refuseArchivedSend(id, rv); err != nil {
		return Item{}, err
	}
	if err := m.refuseToSetup(id, msg); err != nil {
		return Item{}, err
	}
	// A conversation Claude Code deleted cannot continue (transcriptmissing.go);
	// startStopped checks again for one that is not flagged yet.
	if err := m.refuseTranscriptMissing(id); err != nil {
		return Item{}, err
	}
	// "/clear" and the like: the app has its own control (slashdeny.go). The commands
	// Claude last reported count while it is stopped too.
	if ref := refusedSlashCommand(msg.Text, log.offersSlashCommand); ref != nil {
		m.log.Info("refused a slash command the app replaces", "thread", id, "command", ref.Command)
		return Item{}, ref
	}
	attachments, err := messageAttachments(m.opts.AttachmentsDir, msg.Attachments)
	if err != nil {
		return Item{}, err
	}
	prompt := buildPrompt(msg.Text, attachments)
	if prompt == "" {
		return Item{}, fmt.Errorf("%w: the message is empty", ErrInvalidArgument)
	}
	if strings.ContainsRune(prompt, 0) {
		return Item{}, fmt.Errorf("%w: message contains a NUL byte", ErrInvalidArgument)
	}
	s, err := m.Get(ctx, id)
	if err != nil {
		return Item{}, err
	}
	if msg.WakeGuard != nil {
		if msg.Origin != OriginWake || s.Kind != KindResident {
			return Item{}, fmt.Errorf("%w: only a resident wake takes a guard", ErrInvalidArgument)
		}
		if err := m.reserveResidentWake(id, msg.WakeGuard); err != nil {
			return Item{}, err
		}
	}
	var written string // its item, when a setup took it and then let it through
	if s.setupUnfinished() {
		// No process to send it to, and maybe no worktrees yet (setup_actions.go).
		o := &outgoing{text: strings.TrimSpace(msg.Text), composer: strings.TrimSpace(msg.ComposerText), attachments: attachments, prompt: prompt,
			by: strings.TrimSpace(msg.ByThreadID), reply: msg.Reply, shown: msg.shownAttachments}
		var who string
		var fromThread bool
		if o.relation, who, fromThread = m.sender(s, msg); fromThread {
			o.prompt = saidBy(s, o.relation, who, o.by, msg.Reply, prompt)
		}
		m.nameFromFirstMessage(id, log, o)
		it, handled, err := m.sendToSetup(ctx, id, log, o, rv)
		if handled || err != nil {
			if err == nil {
				m.backToList(id, rv)
			}
			return it, err
		}
		written = o.itemID
		if s, err = m.Get(ctx, id); err != nil {
			return Item{}, err
		}
	}
	prompt, dropped := rewriteFileRefs(prompt, m.fileRefRoots(s))
	if len(dropped) > 0 {
		m.log.Warn("file references outside the thread's projects; passing their relative paths", "thread", id, "refs", dropped)
	}
	prompt = m.rewriteRefs(id, prompt, msg.ComposerText)
	// After a stop that was not the user's, the message starts with what happened
	// (resumenote.go); cleared once it went out.
	var note string
	var resume ResumeNote
	if !msg.compact { // it stays for the next message (compact.go)
		note, resume = m.resumeNote(id)
	}
	if note != "" {
		prompt = note + "\n\n" + prompt
	}
	rel, who, fromThread := m.sender(s, msg)
	if fromThread {
		prompt = saidBy(s, rel, who, strings.TrimSpace(msg.ByThreadID), msg.Reply, prompt)
	}
	o := &outgoing{text: strings.TrimSpace(msg.Text), composer: strings.TrimSpace(msg.ComposerText), attachments: attachments, prompt: prompt,
		origin: msg.Origin, wakeTitle: msg.WakeTitle, wakeJSON: msg.WakeJSON, wakeGuard: msg.WakeGuard, by: strings.TrimSpace(msg.ByThreadID), relation: rel, reply: msg.Reply,
		note: note, resume: resume, itemID: written, compact: msg.compact, shown: msg.shownAttachments}
	m.nameFromFirstMessage(id, log, o)
	for {
		live, closing, reserved, _, err := m.lifecycle(id)
		var it Item
		switch {
		case err != nil:
			return Item{}, err
		case msg.WakeGuard != nil && (closing != nil || reserved != nil):
			return Item{}, refuse.Passing("%w: the resident is stopping or starting", ErrFailedPrecondition)
		case live != nil:
			if it, err = live.call(ctx, threadCmd{send: o}); errors.Is(err, errProcessGone) {
				if msg.WakeGuard != nil {
					return Item{}, refuse.Passing("%w: the resident stopped during delivery", ErrFailedPrecondition)
				}
				continue // it is ending: wait for it, then start again
			}
		case closing != nil:
			if err := waitDone(ctx, closing); err != nil {
				return Item{}, err
			}
			continue
		case reserved != nil:
			select {
			case <-reserved:
			case <-ctx.Done():
				return Item{}, ctx.Err()
			}
			continue
		default:
			if it, err = m.startStopped(ctx, id, startOpts{first: o, revive: &rv}); errors.Is(err, errNotStopped) {
				continue
			}
		}
		if err == nil {
			// The user's new turn brings an archived or snoozed thread back to the main
			// list; a creator's message brings back its archived thread (holds.go).
			m.backToList(id, rv)
		}
		return it, err
	}
}

// fileRefRoots resolves a file reference's repository to s's checkout of it
// (checkouts.go). A thread without a project resolves none.
func (m *Manager) fileRefRoots(s Thread) func(projectID string) (string, bool) {
	cos := m.checkouts(s)
	return func(projectID string) (string, bool) {
		if i := slices.IndexFunc(cos, func(c Checkout) bool { return c.ProjectID == projectID && c.Path != "" }); i >= 0 {
			return cos[i].Path, true
		}
		return "", false
	}
}

// Respond implements Store. A thread that is not running has no pending request.
func (m *Manager) Respond(ctx context.Context, id, requestID string, d Decision) (Item, error) {
	if requestID == "" {
		return Item{}, fmt.Errorf("%w: a request id is required", ErrInvalidArgument)
	}
	if IsAppRequest(requestID) {
		return m.answerAppAsk(ctx, id, requestID, d) // the app's own (appask.go)
	}
	if p := m.passUpOf(id, requestID); p != nil {
		return m.answerPassUp(ctx, p, d) // a worker's question passed up to the user (passup.go)
	}
	r, _, err := m.liveOrStopped(ctx, id)
	if err != nil {
		return Item{}, err
	}
	if r == nil {
		log, _ := m.thread(ctx, id) // nil: the bare message
		return Item{}, notPending(ErrFailedPrecondition, log, id, requestID, ": Claude is not running")
	}
	if d.Interrupt && !d.Allow {
		// A deny that stops the turn stops like Interrupt: the user's queued messages are
		// held, not started (cancel.go).
		if conn, err := r.st.connection(); err == nil {
			if log, err := m.thread(ctx, id); err == nil {
				holdUserQueued(ctx, m.writer(id, log), conn, m.opts.ControlTimeout, m.log.With("thread", id))
			}
		}
	}
	it, err := r.call(ctx, threadCmd{requestID: requestID, decision: d})
	if err == nil {
		// One line per answer, beside "claude asks" (E3: the log had none).
		m.log.Info("request answered", "thread", id, "request", requestID, "decision", d.word())
	}
	return it, err
}

// word is the decision as thread.respond names it: allow, allow-session, deny, or
// answer for a question's answers.
func (d Decision) word() string {
	switch {
	case !d.Allow:
		return "deny"
	case len(d.Answers) > 0:
		return "answer"
	case d.ForSession:
		return "allow-session"
	}
	return "allow"
}

// Interrupt implements Store. A thread that is not running has nothing to stop: a
// no-op. With by (another thread asked for it), a turn it stopped leaves a resume note
// (resumenote.go). The user's own queued messages are taken out of Claude's queue first
// and become not sent (cancel.go holdUserQueued): an interrupt stops, it does not start
// them as the next turn.
func (m *Manager) Interrupt(ctx context.Context, id, by string) error {
	if t, ok := m.Snapshot().Thread(id); ok && t.SettingUp() {
		return nil // no turn yet: it must not wait for the setup and stop the first one
	}
	r, s, err := m.liveOrStopped(ctx, id)
	if err != nil || r == nil {
		return err
	}
	// First: the turn may end before the interrupt reaches Claude, and not as interrupted.
	m.dropPutAway(id, "the thread was interrupted")
	conn, err := r.st.connection()
	if err != nil {
		return err
	}
	if log, err := m.thread(ctx, id); err == nil {
		holdUserQueued(ctx, m.writer(id, log), conn, m.opts.ControlTimeout, m.log.With("thread", id))
	}
	if err := controlErr(m.boundedControl(ctx, "interrupt", conn.Interrupt)); err != nil {
		return err
	}
	m.noteInterrupt(id, by, midTurn(s))
	return nil
}

// setLive applies a setting: through Claude's control protocol on a live thread (apply,
// the request named what, bounded by Manager.boundedControl), then on the row; only on
// the row (persisted) for a thread that is not running, which the next spawn reads
// (claudeCommand).
func (m *Manager) setLive(ctx context.Context, id, what string, apply func(context.Context, *claudestream.Conn) error, row func(*Thread)) (Thread, error) {
	// Refused, not queued: spawn may be reading the row, and the setting would be lost.
	if err := m.refuseSettingUp(id, "given a "+what); err != nil {
		return Thread{}, err
	}
	for {
		r, _, err := m.liveOrStopped(ctx, id)
		if err != nil {
			return Thread{}, err
		}
		if r == nil {
			s, ok, err := m.updateStopped(ctx, id, row)
			if err != nil || ok {
				return s, err
			}
			continue // started meanwhile
		}
		select { // a starting process gets it once it answered the handshake
		case <-r.ready:
		case <-r.done:
			continue
		case <-ctx.Done():
			return Thread{}, ctx.Err()
		}
		conn, err := r.st.connection()
		if err != nil {
			return Thread{}, err
		}
		// A way back is checked before Claude is asked, not under the lock across the request:
		// the row follows what Claude took.
		if err := m.refuseMovedNow(ctx, id); err != nil {
			return Thread{}, err
		}
		err = m.boundedControl(ctx, what, func(ctx context.Context) error { return apply(ctx, conn) })
		if errors.Is(err, claudestream.ErrClosed) {
			// The process ended under the request (an idle stop raced it): once the
			// runner is gone the row takes the setting (updateStopped).
			select {
			case <-r.done:
			case <-ctx.Done():
				return Thread{}, ctx.Err()
			}
			continue
		} else if err != nil {
			return Thread{}, controlErr(err)
		}
		s, _ := m.updateFor(ctx, id, true, func(rec *record) { row(&rec.s) })
		return s, nil
	}
}

// SetModel implements Store.
func (m *Manager) SetModel(ctx context.Context, id, model string) (Thread, error) {
	if model == "" {
		return Thread{}, fmt.Errorf("%w: a model is required", ErrInvalidArgument)
	}
	if err := validateModelEffort(model, ""); err != nil {
		return Thread{}, err
	}
	s, err := m.setLive(ctx, id, "model change", func(ctx context.Context, c *claudestream.Conn) error { return c.SetModel(ctx, model) },
		func(s *Thread) { s.Model = model })
	if err == nil {
		m.log.Info("thread model changed", "thread", id, "model", model)
	}
	return s, err
}

// SetPermissionMode implements Store. Only supervised, accept edits and auto: plan and
// bypass are not representable, and Claude's default (no flag: the user's
// defaultMode setting) cannot be selected live.
func (m *Manager) SetPermissionMode(ctx context.Context, id string, mode PermissionMode) (Thread, error) {
	wire := ""
	switch mode {
	case PermissionSupervised:
		wire = claudestream.ModeDefault // what --permission-mode manual is called on the wire
	case PermissionAcceptEdits:
		wire = claudestream.ModeAcceptEdits
	case PermissionAuto:
		wire = claudestream.ModeAuto
	default:
		return Thread{}, fmt.Errorf("%w: permission mode %d (want supervised, accept edits or auto)", ErrInvalidArgument, mode)
	}
	s, err := m.setLive(ctx, id, "permission mode change", func(ctx context.Context, c *claudestream.Conn) error {
		return c.SetPermissionMode(ctx, wire)
	},
		func(s *Thread) { s.PermissionMode = mode })
	if err == nil {
		m.log.Info("thread permission mode changed", "thread", id, "mode", mode.Flag())
	}
	return s, err
}

// boundedControl runs call, a control request named what ("interrupt"), with ctx
// bounded by Options.ControlTimeout: the caller's ctx often has no deadline, and a
// Claude that is stuck never answers. When that bound, not ctx, ends it, the error is a
// *NoAnswerError.
func (m *Manager) boundedControl(ctx context.Context, what string, call func(context.Context) error) error {
	return boundedControl(ctx, what, m.opts.ControlTimeout, call)
}

func boundedControl(ctx context.Context, what string, timeout time.Duration, call func(context.Context) error) error {
	bounded, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	err := call(bounded)
	if errors.Is(err, context.DeadlineExceeded) && ctx.Err() == nil {
		return &NoAnswerError{What: what, After: timeout}
	}
	return err
}

// NoAnswerError: Claude did not answer a control request in time (boundedControl). It
// is a context.DeadlineExceeded.
type NoAnswerError struct {
	What  string // the request: "interrupt"
	After time.Duration
}

func (e *NoAnswerError) Error() string {
	return fmt.Sprintf("Claude did not answer the %s within %s; close or restart the thread", e.What, e.After)
}

// Unwrap makes a NoAnswerError a context.DeadlineExceeded.
func (e *NoAnswerError) Unwrap() error { return context.DeadlineExceeded }

// controlErr maps the CLI's refusal to InvalidArgument and a gone process to
// FailedPrecondition.
func controlErr(err error) error {
	var ce *claudestream.ControlError
	switch {
	case err == nil:
		return nil
	case errors.As(err, &ce):
		return fmt.Errorf("%w: %v", ErrInvalidArgument, ce)
	case errors.Is(err, claudestream.ErrClosed):
		return fmt.Errorf("%w: the thread's process has ended", ErrFailedPrecondition)
	}
	return err
}
