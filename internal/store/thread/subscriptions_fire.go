package thread

import (
	"context"
	"encoding/json"
	"errors"
	"math"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

// Firing and delivering wakes (subscriptions.go, docs/notes/agents-4-wake.md,
// docs/notes/wake-detail.md).
//
// A wake is a user message (Origin OriginWake) whose text is one header line, then a
// fenced JSON block:
//
//	[code-foundry wake] Thread "Write retry backoff tests" (s-…) needs attention: finished. Report: done — 6 table tests.
//	```json
//	{ "kind": "thread", "subscription_id": "sub-…", "condition": "settled", "fired_at": "…", "thread": { … } }
//	```
//
// A thread wake's text has a plain-text body in place of the JSON (waketext.go); the JSON
// is its WakeJSON. It says what its target's row does not: an idle thread's ended turn
// has its "last_message" in the JSON, and one that ended without a word reads "finished
// without a word"; a report filed before the thread's last message (stale) and the
// daemon's own (ReportFinished) are left out of the header and of the JSON's "report"; a
// pending permission prompt or question comes whole in "pending" (request id, tool,
// input, a question's option labels); a thread that created threads has "children"
// counts and "; 2 of its 3 child threads still working" in the header:
//
//	[code-foundry wake] Thread "Add LICENSE" (s-…) needs attention: finished without a word.
//	[code-foundry wake] Thread "Docs lead" (s-…) needs attention: finished; 2 of its 3 child threads still working.
//
// A wake about one of the subscriber's own children counts its siblings, and thread
// wakes firing together go as one message; a lead only waiting on its workers wakes no
// one (subscriptions_batch.go).
//
// The item keeps the header without its prefix (WakeTitle) and the JSON (WakeJSON), so
// the GUI can draw it as a "Woken by …" row. The rate limit: a subscriber gets at most
// Options.WakeLimit (WakeLimit, 60) wakes per rolling WakeWindow (in memory; a daemon
// restart starts over).
// Beyond it a wake is dropped and logged, and once per window the subscriber needs
// attention ("wake limit") with a note saying so; its subscriptions stay.

// wakePrefix starts every wake message's header.
const wakePrefix = "[code-foundry wake] "

// wakeLimitNote is the note of a subscriber whose wakes are being dropped: "Wake limit
// reached (60/hour); wakes are being dropped."
func wakeLimitNote(limit int) string {
	return "Wake limit reached (" + strconv.Itoa(limit) + "/hour); wakes are being dropped."
}

// maxOutputTail bounds a run wake's output_tail.
const maxOutputTail = 4 << 10

// Header bounds (runes): the thread's name, its status reason (a question's text) and
// its report's summary, each cut to one line; the JSON has them whole. The header
// stays near 300 characters.
const (
	maxHeaderName    = 80
	maxHeaderReason  = 120
	maxHeaderSummary = 120
)

// wakeQueue is a subscriber's waiting deliveries; running while its drain goroutine runs;
// holding while drain holds a thread wake open for others to join it (collectBatch).
type wakeQueue struct {
	items   []delivery
	running bool
	holding bool
	// active spans next to delivered. Once past the batch window a delivery
	// may already be inside Send, so ResetResident cannot take it back.
	active bool
	// taken are the wakes the drain took off items and has not sent yet, by subscription:
	// through the batch window (seconds) and while their message is built. Only a Send
	// that started is past stopping. A restart's wakes are under "" and their
	// subscriptions (next). Nil when none.
	taken map[string]Subscription
	// dropped are those of taken a stop or an unsubscribe took back (dropWakesLocked):
	// never sent, never held. By subscription, not for the whole batch: a new subscription
	// that fires after the stop joins the same open batch and goes.
	dropped map[string]bool
}

// take notes d as taken off items. Callers hold s.mu.
func (q *wakeQueue) take(d delivery) {
	if q.taken == nil {
		q.taken = map[string]Subscription{}
	}
	q.taken[d.sub] = d.of
	if d.restart != nil {
		for _, sub := range d.restart.subs {
			q.taken[sub] = Subscription{}
		}
	}
}

// droppedLocked reports whether the taken wake of subscription sub was taken back.
// Callers hold s.mu.
func (q *wakeQueue) droppedLocked(sub string) bool { return q != nil && q.dropped[sub] }

// spentLocked reports whether nothing is left to send: nothing queued, and every wake
// taken was taken back, while the drain waits out a window that no longer matters.
func (q *wakeQueue) spentLocked() bool {
	if len(q.items) > 0 || len(q.taken) == 0 {
		return false
	}
	for sub := range q.taken {
		if !q.dropped[sub] {
			return false
		}
	}
	return true
}

// delivery is a wake to send, or (limit) the wake limit to tell. msg makes the message
// when it is sent, off the locks; a thread wake has thread instead (it reads its
// target's items then, and may join others in one message: subscriptions_batch.go); the
// wakes of a restart have restart (subscriptions_restart.go), which batches like one.
type delivery struct {
	sub string // the subscription: the log, and taking a wake back (dropWakesLocked)
	// of is that subscription as it fired: all that is left of a one-shot once it fired.
	of  Subscription
	msg func(context.Context) Message
	// after runs once msg was sent (a delivered wake only): a head_pushed wake to a
	// review thread records the head it took (prlink_review_push.go). Nil for none.
	after   func(context.Context)
	thread  func(context.Context) threadWakePart
	restart *restartWakes
	limit   bool
	// queued is when it was queued (the monotonic clock: the batch window); slot is its
	// wake limit slot (Options.Now), zero when it joins a batch that has one.
	queued time.Time
	slot   time.Time
}

// fireLocked fires r: unless the subscriber is over the wake limit, it counts the fire
// on r (FiredCount, LastFiredAt) and queues the message build makes. It reports
// whether the wake was queued; a dropped one (over the limit, or the Manager shutting
// down) leaves r as it was. Callers hold m.mu and
// m.subs.mu, and keep or remove r themselves (firedLocked).
func (m *Manager) fireLocked(r *subRec, build func(Subscription, time.Time) Message) bool {
	return m.fireAfterLocked(r, build, nil)
}

// fireAfterLocked is fireLocked with after run once the wake was sent (delivery.after).
func (m *Manager) fireAfterLocked(r *subRec, build func(Subscription, time.Time) Message, after func(context.Context)) bool {
	return m.fireLaterLocked(r, math.MaxInt64, func(s Subscription, at time.Time) delivery {
		msg := build(s, at)
		return delivery{msg: func(context.Context) Message { return msg }, after: after}
	})
}

// fireThreadLocked fires r about thread t, as published: the wake is t as of now, its
// children counted now, and the detail its items hold (wakeDetailOf) read when the wake
// is sent (the items are not read under m.mu). Callers hold m.mu and m.subs.mu.
func (m *Manager) fireThreadLocked(r *subRec, t Thread) bool {
	if h, ok := m.subs.held[t.ID][r.s.ID]; ok && len(h.wakeExtra) > 0 {
		// The held wake's extra notes (a forward's) go on this one, each kept as itself
		// so one said again is not repeated (addExtraLocked), ahead of the newer ones.
		later := r.extra
		r.extra = nil
		for _, n := range h.wakeExtra {
			r.addExtraLocked(n, 0)
		}
		for _, x := range later {
			r.addExtraLocked(x.text, x.through)
		}
	}
	m.subs.unholdLocked(t.ID, r.s.ID) // this fire replaces a held one (subscriptions_hold.go)
	m.subs.ungroupLocked(r.s)         // and one held for its group (subscriptions_group.go)
	kids := m.childrenLocked(t.ID)
	return m.fireLaterLocked(r, t.HandledThrough, func(s Subscription, at time.Time) delivery {
		return delivery{thread: func(ctx context.Context) threadWakePart { return m.threadPart(ctx, s, t, at, kids) }}
	})
}

// threadPart is sub's wake about thread t, fired at, with t's children kids: the
// detail is read from t's items now (off the locks).
func (m *Manager) threadPart(ctx context.Context, sub Subscription, t Thread, at time.Time, kids wakeChildren) threadWakePart {
	d := wakeDetail{children: kids}
	if items, err := m.Items(ctx, t.ID); err != nil {
		m.log.Warn("wake detail: read the thread's items", "thread", t.ID, "err", err)
	} else {
		d = wakeDetailOf(t, itemsUntil(items.Items, at), kids)
	}
	if Meets(CondIdle, t) {
		d.checkouts = m.wakeCheckouts(ctx, t)
	}
	return threadWakePart{sub: sub, t: t, at: at, d: d}
}

// childrenLocked counts the threads thread id created that are not archived; a child
// works as threadWorking has it (a lead with working children works). Callers hold
// m.mu.
func (m *Manager) childrenLocked(id string) wakeChildren {
	var c wakeChildren
	kids := m.kidsLocked()
	for _, k := range kids[id] {
		c.Total++
		if threadWorking(k, kids, map[string]bool{id: true}) {
			c.Working++
		}
		if k.Report.Status != ReportNone {
			c.Reported++
		}
	}
	return c
}

// fireLaterLocked is fireLocked with the delivery build makes. A thread wake that will
// join one already waiting for the subscriber (joinsBatchLocked) takes no wake limit
// slot: a batch counts as one wake. handled is a thread target's HandledThrough: the
// wake carries the extra notes it reached (subRec.dueExtra).
func (m *Manager) fireLaterLocked(r *subRec, handled int64, build func(Subscription, time.Time) delivery) bool {
	s := m.subs
	now := m.opts.Now().Round(0).Truncate(time.Millisecond)
	subscriber := r.s.SubscriberID
	if m.closed {
		// The daemon is stopping (its runners' ends commit as they go): not a fire, so a
		// one-shot subscription is kept. A thread target's is recorded and the next start
		// delivers it (subscriptions_restart.go).
		m.suppressLocked(r, now)
		return false
	}
	sub := r.s
	due, rest := r.dueExtra(handled)
	if !r.s.Repeat {
		// A one-shot goes with this wake (firedLocked): a note still waiting for its
		// message rides on it rather than vanishing with the subscription.
		for _, x := range rest {
			due = append(due, x.text)
		}
		rest = nil
	}
	sub.Note = joinNotes(r.s.Note, due) // with the notes for this wake only (subRec.extra)
	sub.wakeExtra = due
	d := build(sub, now)
	joins := d.thread != nil && m.joinsBatchLocked(subscriber)
	if !joins && !s.allowLocked(subscriber, now, m.opts.WakeLimit) {
		m.log.Warn("wake dropped: the subscriber reached the wake limit", "thread", subscriber, "subscription", r.s.ID,
			"target", r.s.TargetID, "limit", m.opts.WakeLimit, "window", WakeWindow.String())
		if last, ok := s.noted[subscriber]; !ok || now.Sub(last) >= WakeWindow {
			s.noted[subscriber] = now
			m.enqueueLocked(subscriber, delivery{sub: r.s.ID, limit: true})
		}
		return false
	}
	r.s.FiredCount++
	r.s.LastFiredAt = now
	d.sub, d.of, d.queued = r.s.ID, sub, m.opts.batchClock.Now()
	if !joins {
		d.slot = now
	}
	m.enqueueLocked(subscriber, d)
	r.extra = rest
	m.log.Info("wake subscription fired", "subscription", r.s.ID, "subscriber", subscriber, "target", r.s.TargetID,
		"condition", r.s.Condition, "fired_count", r.s.FiredCount, "joins_batch", joins)
	return true
}

// allowLocked counts a wake to subscriber at now when it is under the limit.
func (s *subscriptions) allowLocked(subscriber string, now time.Time, limit int) bool {
	kept := s.sent[subscriber][:0]
	for _, t := range s.sent[subscriber] {
		if now.Sub(t) < WakeWindow {
			kept = append(kept, t)
		}
	}
	if len(kept) >= limit {
		s.sent[subscriber] = kept
		return false
	}
	s.sent[subscriber] = append(kept, now)
	return true
}

// enqueueLocked queues d for subscriber and starts its drain goroutine when none runs.
// Nothing is queued once the Manager is shutting down. Callers hold m.mu and m.subs.mu.
func (m *Manager) enqueueLocked(subscriber string, d delivery) {
	if m.closed {
		return // fireLocked does not fire then; a wake limit note can wait
	}
	s := m.subs
	q := s.queues[subscriber]
	if q == nil {
		q = &wakeQueue{}
		s.queues[subscriber] = q
	}
	if m.heldLocked(subscriber) && q.coalesceLocked(d) {
		return // a held queue keeps a subscription's latest wake (wakebackoff.go)
	}
	q.items = append(q.items, d)
	if q.running {
		return
	}
	q.running = true
	m.wg.Add(1)
	go m.drain(subscriber)
}

// next pops subscriber's next delivery; false (and the queue gone) when it is empty. A
// thread wake popped while batching is on holds the queue open (holding) for others to
// join it (collectBatch).
func (s *subscriptions) next(subscriber string, batching bool) (delivery, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	q := s.queues[subscriber]
	if q == nil || len(q.items) == 0 {
		delete(s.queues, subscriber)
		return delivery{}, false
	}
	d := q.items[0]
	q.items = q.items[1:]
	q.active = true
	q.holding = batching && d.batched()
	if d.batched() {
		q.take(d)
	}
	return d, true
}

// delivered ends what next and collectBatch took: the drain is done with it.
func (s *subscriptions) delivered(subscriber string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if q := s.queues[subscriber]; q != nil {
		q.taken, q.dropped = nil, nil
		q.active = false
	}
}

// drain delivers subscriber's wakes in order through Send (a busy thread's Claude picks
// the message up mid-turn, a stopped one starts with it, a snoozed one stays snoozed:
// holds.go),
// until its queue is empty.
func (m *Manager) drain(subscriber string) {
	defer m.wg.Done()
	for {
		// After a failed start the queue waits, rather than start Claude again for every
		// wake (wakebackoff.go).
		m.holdWakes(subscriber)
		d, ok := m.subs.next(subscriber, m.opts.WakeBatch > 0)
		if !ok {
			// Quiet now, unless the wake started a turn: a wake held about it may go. A
			// subscriber waiting only on wakes that were dropped (archived targets,
			// archive_wakes.go) waits no more.
			m.mu.Lock()
			m.releaseHeldLocked(subscriber)
			m.rewaitLocked([]string{subscriber})
			m.checkLeadLocked(subscriber) // a worker's prompt no wake told it of (passup_backstop.go)
			m.mu.Unlock()
			return
		}
		switch {
		case d.limit:
			m.wakeLimitReached(subscriber)
		case d.batched():
			m.deliverThreadWakes(subscriber, m.collectBatch(subscriber, d))
		default:
			msg := m.withWakeNote(subscriber, d.msg(m.ctx), nil)
			if _, err := m.Send(m.ctx, subscriber, msg); err != nil {
				m.log.Warn("wake not delivered", "thread", subscriber, "subscription", d.sub, "err", err)
			} else {
				m.log.Info("woke thread", "thread", subscriber, "subscription", d.sub, "wake", msg.WakeTitle)
				if d.after != nil {
					d.after(m.ctx)
				}
			}
		}
		m.subs.delivered(subscriber)
	}
}

// wakeLimitReached tells subscriber that its wakes are being dropped: NeedsAttention
// ReasonWakeLimit and a note, on its runner when it is running (streamStatus), else on
// its row.
func (m *Manager) wakeLimitReached(id string) {
	ctx := m.ctx
	for {
		live, closing, reserved, _, err := m.lifecycle(id)
		switch {
		case err != nil:
			return
		case live != nil:
			if _, err := live.call(ctx, threadCmd{wakeLimit: true}); errors.Is(err, errProcessGone) {
				continue
			} else if err != nil {
				m.log.Warn("tell the wake limit", "thread", id, "err", err)
			}
			return
		case closing != nil:
			if waitDone(ctx, closing) != nil {
				return
			}
			continue
		case reserved != nil:
			select {
			case <-reserved:
			case <-ctx.Done():
				return
			}
			continue
		}
		log, err := m.thread(ctx, id)
		if err != nil {
			return
		}
		now := m.opts.Now()
		_, ok, err := m.updateStopped(id, func(s *Thread) { s.setStatus(StatusNeedsAttention, ReasonWakeLimit, now) })
		if err != nil {
			return
		}
		if !ok {
			continue // started meanwhile
		}
		w := itemWriter{log: log, save: func(it Item) { m.saveItem(id, it) }}
		w.add(Item{ID: "note-" + itemSuffix(), Kind: KindNote, Text: wakeLimitNote(m.opts.WakeLimit)})
		return
	}
}

// onWakeLimit is wakeLimitReached on the runner's goroutine.
func (r *runner) onWakeLimit() Item {
	st := r.st
	st.sd.wakeLimit = true
	it := st.proj.w.add(Item{ID: st.proj.nextID("note"), Kind: KindNote, Text: wakeLimitNote(r.m.opts.WakeLimit)})
	r.log().info("wake limit reached; wakes are being dropped", "limit", r.m.opts.WakeLimit)
	r.acknowledgeIfViewed()
	r.checkStatus()
	return it
}

// The JSON payloads. Field order is the output's.

type wakeThreadPayload struct {
	Kind           wakeWord `json:"kind"`
	SubscriptionID string   `json:"subscription_id"`
	Note           string   `json:"note,omitempty"`
	Condition      wakeWord `json:"condition"`
	FiredAt        string   `json:"fired_at"`
	// AfterRestart: fired by the daemon's stop or for a thread it interrupted, sent
	// after the restart (subscriptions_restart.go).
	AfterRestart bool       `json:"after_restart,omitempty"`
	Thread       wakeThread `json:"thread"`
}

type wakeThread struct {
	ID           string      `json:"id"`
	Name         string      `json:"name"`
	State        wakeWord    `json:"state"`
	Status       wakeWord    `json:"status"`
	StatusReason string      `json:"status_reason"`
	ProjectID    string      `json:"project_id"`
	WorktreePath string      `json:"worktree_path"`
	CreatedBy    string      `json:"created_by"`
	Labels       []string    `json:"labels"`
	Report       *wakeReport `json:"report"`
	// LastMessage is the ended turn's last assistant text as it was written, cut only at
	// maxLastMessage runes. Report is left out when it adds nothing to it: the daemon's
	// own (ReportFinished), or one filed before the thread's last message.
	LastMessage string `json:"last_message,omitempty"`
	// Checkouts is what git says about its checkouts once the turn ended, and
	// PullRequests the pull requests linked to it: observed, not the thread's claim.
	Checkouts    []CheckoutFacts `json:"checkouts,omitempty"`
	PullRequests []string        `json:"pull_requests,omitempty"`
	// Pending is the request a "permission: …" or "question: …" reason describes.
	Pending *wakePending `json:"pending,omitempty"`
	// Children counts the threads it created that are not archived; nil for none.
	Children *wakeChildren `json:"children,omitempty"`
	// Siblings counts the subscriber's own children when this thread is one of them
	// (subscriptions_batch.go); nil otherwise.
	Siblings *wakeSiblings `json:"siblings,omitempty"`
	// StartedAt is the first user message of the turn the wake is about (its brief, a
	// follow-up or a wake; not a message read mid-turn): when that turn started. RanFor is how long it ran from then to
	// its end (a turn still going, or waiting on a prompt: to the fire), "2m 22s"; both
	// left out for a thread that never got a message.
	StartedAt string `json:"started_at,omitempty"`
	RanFor    string `json:"ran_for,omitempty"`
}

// wakePending is a pending permission prompt or question: what `thread respond` needs.
type wakePending struct {
	Kind      wakeWord `json:"kind"` // "permission" or "question"
	RequestID string   `json:"request_id"`
	Tool      string   `json:"tool"`
	// Input is the tool's input: its JSON, or a string cut at maxPendingInput bytes
	// when longer (`thread read --full` has it whole).
	Input any `json:"input"`
	// Question and Options (the labels `--answer` takes) are a question's first;
	// Questions all of them when it asks more than one.
	Question  string         `json:"question,omitempty"`
	Options   []string       `json:"options,omitempty"`
	Questions []wakeQuestion `json:"questions,omitempty"`
}

type wakeQuestion struct {
	Question string   `json:"question"`
	Options  []string `json:"options"`
}

// wakeChildren counts a thread's children (created_by it, not archived): Working are
// not settled, or wait on working children of their own (threadWorking); Reported have
// a report.
type wakeChildren struct {
	Working  int `json:"working"`
	Reported int `json:"reported"`
	Total    int `json:"total"`
}

type wakeReport struct {
	Status  wakeWord        `json:"status"`
	Summary string          `json:"summary"`
	Data    json.RawMessage `json:"data"`
	At      string          `json:"at"`
}

type wakeRunPayload struct {
	Kind           wakeWord `json:"kind"`
	SubscriptionID string   `json:"subscription_id"`
	Note           string   `json:"note,omitempty"`
	Condition      wakeWord `json:"condition"`
	FiredAt        string   `json:"fired_at"`
	Run            wakeRun  `json:"run"`
}

type wakeRun struct {
	ID         string `json:"id"`
	ActionID   string `json:"action_id"`
	ActionName string `json:"action_name"`
	ProjectID  string `json:"project_id"`
	ExitCode   int    `json:"exit_code"`
	StartedAt  string `json:"started_at"`
	FinishedAt string `json:"finished_at"`
	OutputTail string `json:"output_tail"`
}

// wakeTime is a time in a wake's JSON: RFC 3339 in UTC with milliseconds, "" for none.
func wakeTime(t time.Time) string {
	if t.IsZero() {
		return ""
	}
	return t.UTC().Format("2006-01-02T15:04:05.000Z07:00")
}

// statusName is a status in a wake's JSON.
var statusNames = map[Status]string{
	StatusUnknown: "unknown", StatusBusy: "busy", StatusIdle: "idle", StatusNeedsAttention: "needs_attention", StatusError: "error",
}

// wakeDetail is what a thread wake says beyond the thread row: its children, and what
// its items hold (wakeDetailOf).
type wakeDetail struct {
	children wakeChildren
	// staleReport: its report was filed before its last message (a follow-up, a wake), so
	// it describes an older turn.
	staleReport bool
	// silent: the turn ended without a word.
	silent bool
	// lastMessage is the ended turn's last assistant text, whole (cutMessage).
	lastMessage string
	// checkouts is what git says about its checkouts now the turn ended (threadPart).
	checkouts []CheckoutFacts
	pending   *wakePending
	// siblings counts the subscriber's children when the target is one of them; set
	// when the wake is sent (subscriptions_batch.go).
	siblings *wakeSiblings
	// archived are the subscriber's group members archived while the group waited
	// (archive_group.go): they go in siblings.
	archived []wakeSibling
	// afterRestart: sent by a restart (subscriptions_restart.go); appStopped: the
	// target's turn was cut by the stop.
	afterRestart, appStopped bool
	// startedAt is when the turn started (lastTurn); endedAt the turn end after
	// it when the thread is idle (zero while it works or waits on a prompt).
	startedAt, endedAt time.Time
}

// Wake detail bounds: the last assistant message (runes) and a pending request's tool
// input (bytes). 16 Ki runes is over three times the longest final message of 425 a
// child wrote (docs/notes/wake-final-message.md): the cut is a safety net, not a summary.
const (
	maxLastMessage  = 16 << 10
	maxPendingInput = 4 << 10
)

// cutMessage is s, cut at maxLastMessage runes with a marker saying where the rest is.
func cutMessage(s string) string {
	n := utf8.RuneCountInString(s)
	if n <= maxLastMessage {
		return s
	}
	return string([]rune(s)[:maxLastMessage]) + "… [" + strconv.Itoa(n-maxLastMessage) + " more characters; thread read --full has it all]"
}

// lastTurn is what t's items say about its latest turn: when it started (the first
// top-level user message of any origin after the turn before it ended), when it ended
// (zero while it runs) and its last assistant text (after the last user message).
// Subagents' items are skipped. A message Claude read mid-turn (a steer, the answer to a
// thread ask: queued.go places it there) is no new turn: the turn's start stays, or
// "Ran for" would count from it and a report filed earlier in the turn would read stale.
func lastTurn(items []Item) (started, ended time.Time, text string) {
	inTurn := false
	for _, it := range items {
		if it.ParentToolUseID != "" {
			continue
		}
		switch it.Kind {
		case KindUserMessage:
			if it.Queued || it.Unsent {
				continue // not read (yet): no part of a turn
			}
			if !inTurn {
				started, ended, inTurn = it.CreatedAt, time.Time{}, true
			}
			text = ""
		case KindAssistantText:
			if s := strings.TrimSpace(it.Text); s != "" {
				text = s
			}
		case KindTurnEnd:
			ended, inTurn = it.CreatedAt, false
		}
	}
	return started, ended, text
}

// itemsUntil is items without the turn a message after the fire started: a wake is built
// after it fired (the batch window at least), and it is about the turn that ended then.
// A fire's time is cut to the millisecond, so an item's is too: a message written in the
// fire's own millisecond came before it.
func itemsUntil(items []Item, at time.Time) []Item {
	for i, it := range items {
		if it.Kind == KindUserMessage && it.ParentToolUseID == "" && it.CreatedAt.Truncate(time.Millisecond).After(at) {
			return items[:i]
		}
	}
	return items
}

// wakeDetailOf reads a thread wake's detail from t's items: whether the report is older
// than the turn's start (lastTurn: a follow-up or a wake, not a steer), the ended turn's last
// assistant text, and the request a "permission: …" or "question: …" reason describes.
func wakeDetailOf(t Thread, items []Item, kids wakeChildren) wakeDetail {
	d := wakeDetail{children: kids}
	lastUser, turnEnd, last := lastTurn(items)
	d.startedAt = lastUser
	if Meets(CondIdle, t) && !lastUser.IsZero() && !turnEnd.Before(lastUser) {
		d.endedAt = turnEnd
	}
	d.staleReport = reportOlder(t.Report, lastUser)
	if Meets(CondIdle, t) {
		d.lastMessage = LastSaid(t, items)
		d.silent = last == "" && !lastUser.IsZero()
	}
	if t.Status == StatusNeedsAttention && isRequestReason(t.StatusReason) {
		d.pending = pendingRequestOf(t, items)
	}
	return d
}

// pendingRequestOf is the request t's reason describes: the item of its
// PendingRequestID, else the oldest pending one that reads as the reason; nil when
// none is found.
func pendingRequestOf(t Thread, items []Item) *wakePending {
	for _, it := range items {
		switch {
		case it.Request == nil:
			continue
		case t.PendingRequestID != "" && it.Request.RequestID != t.PendingRequestID:
			continue
		case t.PendingRequestID == "" && (it.Request.State != RequestPending || requestReason(it) != t.StatusReason):
			continue
		}
		return wakePendingOf(it)
	}
	return nil
}

// wakePendingOf is a request item in a wake.
func wakePendingOf(it Item) *wakePending {
	r := it.Request
	p := &wakePending{Kind: "permission", RequestID: r.RequestID, Tool: r.ToolName, Input: pendingInput(r.InputJSON)}
	if it.Kind != KindQuestion {
		return p
	}
	p.Kind = "question"
	qs := questionsOf(r.InputJSON)
	for i, q := range qs {
		labels := make([]string, 0, len(q.Options))
		for _, o := range q.Options {
			labels = append(labels, o.Label)
		}
		if i == 0 {
			p.Question, p.Options = q.Question, labels
		}
		if len(qs) > 1 {
			p.Questions = append(p.Questions, wakeQuestion{Question: q.Question, Options: labels})
		}
	}
	return p
}

// pendingInput is a tool input in a wake: the JSON itself up to maxPendingInput bytes,
// else its head as a string with a marker.
func pendingInput(in string) any {
	switch {
	case in == "":
		return nil
	case len(in) <= maxPendingInput && json.Valid([]byte(in)):
		return json.RawMessage(in)
	case len(in) <= maxPendingInput:
		return in
	}
	head := cutUTF8(in, maxPendingInput)
	return head + "… [" + strconv.Itoa(len(in)-len(head)) + " more bytes; thread read --full has it all]"
}

// threadWake is the wake message of sub about thread t, fired at, with detail d.
func threadWake(sub Subscription, t Thread, at time.Time, d wakeDetail) Message {
	return wakeTextMessage(joinSentences(partTitle(sub, t, d), siblingsSentence(d.siblings)), threadWakePayload(sub, t, at, d), wakeBody(sub, t, d))
}

// partTitle is the header of sub's wake about t: threadWakeTitle, and what it says of the
// subscriber's message (replySentence).
func partTitle(sub Subscription, t Thread, d wakeDetail) string {
	return joinSentences(threadWakeTitle(sub.Condition, t, d), replySentence(sub, t))
}

// threadWakePayload is the JSON of sub's wake about thread t, fired at, with detail d.
func threadWakePayload(sub Subscription, t Thread, at time.Time, d wakeDetail) wakeThreadPayload {
	p := wakeThreadPayload{Kind: "thread", SubscriptionID: sub.ID, Note: sub.Note, Condition: wakeWord(sub.Condition), FiredAt: wakeTime(at), AfterRestart: d.afterRestart, Thread: wakeThread{
		ID: t.ID, Name: t.Name, State: wakeWord(t.State.String()), Status: wakeWord(statusNames[t.Status]), StatusReason: t.StatusReason,
		ProjectID: t.ProjectID, WorktreePath: t.WorktreePath, CreatedBy: t.CreatedBy, Labels: t.Labels,
		LastMessage: d.lastMessage, Checkouts: d.checkouts, PullRequests: pullRequestURLs(t), Pending: d.pending, Siblings: d.siblings,
	}}
	if p.Thread.Labels == nil {
		p.Thread.Labels = []string{}
	}
	if !d.staleReport {
		p.Thread.Report = wakeReportOf(t.Report)
	}
	if !d.startedAt.IsZero() {
		end := d.endedAt
		if end.IsZero() {
			end = at
		}
		p.Thread.StartedAt, p.Thread.RanFor = wakeTime(d.startedAt), RunTime(end.Sub(d.startedAt))
	}
	if d.children.Total > 0 {
		kids := d.children
		p.Thread.Children = &kids
	}
	return p
}

// wakeReportOf is a report in a wake's JSON; nil for none, and for the daemon's own,
// which is only the head of last_message.
func wakeReportOf(rep Report) *wakeReport {
	if rep.Status == ReportNone || rep.Status == ReportFinished {
		return nil
	}
	r := &wakeReport{Status: wakeWord(rep.Status.String()), Summary: rep.Summary, At: wakeTime(rep.At), Data: json.RawMessage("null")}
	if rep.Data != "" && json.Valid([]byte(rep.Data)) {
		r.Data = json.RawMessage(rep.Data)
	}
	return r
}

// threadWakeTitle is a thread wake's header without its prefix, for example
// `Thread "Fix the login" (s-1) needs attention: finished.`,
// `Thread "Ask" (s-2) needs attention: finished. Report: blocked — no access.`,
// `Thread "Lead" (s-3) is idle: at prompt; 2 of its 3 child threads still working.`,
// `Thread "Docs" (s-4) needs attention: finished without a word.` or `Thread "Tests" (s-5)
// crashed: its process died (not stopped by anyone).` The verb is the condition's, or for
// settled and idle the status's. A report is quoted only while it is current (not
// staleReport) and says what the last message does not (quotedReport).
func threadWakeTitle(c Condition, t Thread, d wakeDetail) string {
	who := "Thread " + t.ID
	if t.Name != "" {
		who = "Thread " + strconv.Quote(oneLine(t.Name, maxHeaderName)) + " (" + t.ID + ")"
	}
	var what string
	switch c {
	case CondAttention:
		what = "needs attention"
	case CondError:
		what = "has an error"
	case CondDisconnected:
		what = "is disconnected"
	default: // settled, idle: what the status says
		switch t.Status {
		case StatusNeedsAttention:
			what = "needs attention"
		case StatusError:
			what = "has an error"
		default:
			what = "is idle"
		}
	}
	line := who + " " + what
	if t.StatusReason != "" {
		line += ": " + oneLine(t.StatusReason, maxHeaderReason)
	}
	switch {
	case t.SetupStopped() && t.Setup.Error != "":
		line += ": " + oneLine(t.Setup.Error, maxHeaderReason)
	case t.Status == StatusError && t.StatusReason == ReasonCrashed:
		// Not "interrupted": no one stopped it, so no one needs asking before it resumes.
		line = who + " crashed: its process died (not stopped by anyone)"
	case d.appStopped:
		line = who + " was interrupted when the app stopped"
	case d.silent:
		line += " without a word"
	}
	if k := d.children; k.Working > 0 {
		if k.Total == 1 {
			line += "; its child thread is still working"
		} else {
			line += "; " + strconv.Itoa(k.Working) + " of its " + strconv.Itoa(k.Total) + " child threads still working"
		}
	}
	line = endSentence(line)
	if quotedReport(t.Report, d) {
		line += " Report: " + t.Report.Status.String()
		if sum := oneLine(t.Report.Summary, maxHeaderSummary); sum != "" {
			line += " — " + sum
		}
		line = endSentence(line)
	}
	return line
}

// quotedReport reports whether a wake's header quotes rep: a current report that is not
// the daemon's own, unless it only says done beside the thread's own last message.
func quotedReport(rep Report, d wakeDetail) bool {
	switch {
	case rep.Status == ReportNone || rep.Status == ReportFinished || d.staleReport:
		return false
	case rep.Status == ReportDone && d.lastMessage != "":
		return false
	}
	return true
}

// RunTime is how long a turn ran, to the second: "42s", "2m 22s", "3m", "1h 5m" (whole
// minutes past an hour); "0s" for none or less.
func RunTime(d time.Duration) string {
	d = d.Round(time.Second)
	if d <= 0 {
		return "0s"
	}
	h, m, s := int(d/time.Hour), int(d%time.Hour/time.Minute), int(d%time.Minute/time.Second)
	switch {
	case h > 0 && m > 0:
		return strconv.Itoa(h) + "h " + strconv.Itoa(m) + "m"
	case h > 0:
		return strconv.Itoa(h) + "h"
	case m > 0 && s > 0:
		return strconv.Itoa(m) + "m " + strconv.Itoa(s) + "s"
	case m > 0:
		return strconv.Itoa(m) + "m"
	}
	return strconv.Itoa(s) + "s"
}

// endSentence ends s with a period unless it ends in one, "!", "?" or "…".
func endSentence(s string) string {
	if strings.HasSuffix(s, ".") || strings.HasSuffix(s, "!") || strings.HasSuffix(s, "?") || strings.HasSuffix(s, "…") {
		return s
	}
	return s + "."
}

// runWake is the wake message of sub about run, fired at.
func runWake(sub Subscription, run ActionRun, at time.Time) Message {
	p := wakeRunPayload{Kind: "action-run", SubscriptionID: sub.ID, Note: sub.Note, Condition: wakeWord(CondFinished), FiredAt: wakeTime(at), Run: wakeRun{
		ID: run.ID, ActionID: run.ActionID, ActionName: run.ActionName, ProjectID: run.ProjectID, ExitCode: run.ExitCode,
		StartedAt: wakeTime(run.StartedAt), FinishedAt: wakeTime(run.FinishedAt), OutputTail: outputTail(run.Output, maxOutputTail),
	}}
	name := run.ActionName
	if name == "" {
		name = run.ActionID
	}
	title := "Action " + strconv.Quote(name) + " run " + run.ID + " finished with exit " + strconv.Itoa(run.ExitCode) + "."
	return wakeMessage(title, p)
}

// wakeMessage is the message of a wake with header title and payload p.
func wakeMessage(title string, p any) Message {
	data, err := json.MarshalIndent(p, "", "  ")
	if err != nil {
		data = []byte("{}") // the payloads are plain structs: never happens
	}
	j := string(data)
	return Message{
		Text:   wakePrefix + title + "\n```json\n" + j + "\n```",
		Origin: OriginWake, WakeTitle: title, WakeJSON: j,
	}
}

// oneLine collapses s's whitespace to single spaces and cuts it to max runes with "…".
func oneLine(s string, max int) string {
	s = strings.Join(strings.Fields(s), " ")
	if utf8.RuneCountInString(s) <= max {
		return s
	}
	r := []rune(s)
	return strings.TrimSpace(string(r[:max-1])) + "…"
}

// cutUTF8 is s cut to at most n bytes on a rune boundary.
func cutUTF8(s string, n int) string {
	if len(s) <= n {
		return s
	}
	for n > 0 && !utf8.RuneStart(s[n]) {
		n--
	}
	return s[:n]
}

// outputTail is the last max bytes of s, starting on a rune boundary.
func outputTail(s string, max int) string {
	if len(s) <= max {
		return s
	}
	cut := len(s) - max
	for cut < len(s) && !utf8.RuneStart(s[cut]) {
		cut++
	}
	return s[cut:]
}
