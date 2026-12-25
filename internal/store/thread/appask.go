package thread

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"
)

// The app's own requests. A thread asked the daemon for something that the user has to allow
// first (internal/store/request keeps the queue and carries out what was allowed). To the user
// it is a permission request like Claude's own: an item on the thread, which the docked card,
// Needs you and the bell show, and a status "permission: …" while it is open. Unlike Claude's
// it does not block the thread, and it outlives the process and the daemon.
//
// A worker is not in the sidebar, so its request also stands on the thread above it that is
// (askHostLocked), as "<worker> asks". It is the user's to answer, never the lead's: a lead is
// told nothing of it, and the worker reads as waiting until it is answered.
//
// The items are in the threads' logs. What is open is in memory (Manager.asks); the queue
// opens each again when the daemon starts (OpenAppAsk finds the items that are there).

// AppRequestPrefix starts the id of every request of the app's own.
const AppRequestPrefix = "rq-"

// hostedSuffix ends the id of a worker's request on the thread that shows it to the user.
const hostedSuffix = "-w"

// appTool is the tool of a request of the app's own.
const appTool = "code-foundry"

// IsAppRequest reports whether requestID is a request of the app's own, which only the user
// answers.
func IsAppRequest(requestID string) bool { return strings.HasPrefix(requestID, AppRequestPrefix) }

// AppRequestID is the queue's id of requestID, on whichever thread it stands.
func AppRequestID(requestID string) string { return strings.TrimSuffix(requestID, hostedSuffix) }

// AppRequest is what a request of the app's own has beside a tool's. Its Title, Description
// (the thread's reason) and InputJSON (a "command") are the Request's.
type AppRequest struct {
	// Action is the command that the thread called, such as "terminal.new".
	Action string
	// Summary is it in one line: "Run brew install jq".
	Summary string
	// Note says what comes of a yes: where a command runs, and what the thread gets.
	Note string `json:",omitempty"`
	// Allow and Deny are the words on the buttons.
	Allow, Deny string
	// Danger draws the yes as a warning.
	Danger bool `json:",omitempty"`
	// InThread: the user can also allow it for the rest of the thread.
	InThread bool `json:",omitempty"`
	// Terminal is the user's terminal that a thread asks to read. It is the user's own, so it
	// goes to the window only, never in a record that a thread or a page reads.
	Terminal *AppTerminal `json:",omitempty"`
}

// AppTerminal is what the user is shown of a terminal that a thread asks to read.
type AppTerminal struct {
	// Name is what runs in it, Folder where it is.
	Name, Folder string
	// Command is the command line that runs in it, or the last one that did.
	Command string `json:",omitempty"`
	// Tail are its last lines.
	Tail []string `json:",omitempty"`
}

// AppAsk is a request of the app's own, to put before the user.
type AppAsk struct {
	ID, ThreadID string
	At           time.Time
	Title        string
	// Command is the command line in the box, "" when it is about something else.
	Command string
	// Text is what the box shows when it is no command line: a thread's first message, the values
	// of settings. "" for none.
	Text string
	// Reason is what the thread says it is for.
	Reason string
	App    AppRequest
}

// appAsk is an open one. Guarded by m.mu.
type appAsk struct {
	AppAsk
	// host is the thread that shows it to the user: ThreadID, or the one above it.
	host string
	// shown: its items are written.
	shown bool
}

// AppAskHooks are how the thread store reaches the queue.
type AppAskHooks interface {
	// AnswerAppAsk is the user's answer to request id.
	AnswerAppAsk(ctx context.Context, id string, d Decision) error
	// DropAppAsks forgets everything that thread id asked, what it was allowed for good, and
	// what still runs for it: the thread is being archived or removed.
	DropAppAsks(ctx context.Context, id string)
}

// SetAppAsks connects the queue, before anything can ask.
func (m *Manager) SetAppAsks(h AppAskHooks) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.appAsks = h
}

// request is a as an item's request, under id.
func (a AppAsk) request(id string) *Request {
	app := a.App
	r := &Request{RequestID: id, ToolName: appTool, DisplayName: "Code Foundry", Title: a.Title, Description: a.Reason, State: RequestPending, App: &app}
	switch {
	case a.Command != "":
		b, _ := json.Marshal(map[string]string{"command": a.Command}) // strings always encode
		r.InputJSON = string(b)
	case a.Text != "":
		b, _ := json.Marshal(map[string]string{"text": a.Text})
		r.InputJSON = string(b)
	}
	return r
}

// OpenAppAsk puts a before the user. Opening one that is there already writes nothing.
func (m *Manager) OpenAppAsk(ctx context.Context, a AppAsk) error {
	m.mu.Lock()
	rec, err := m.record(a.ThreadID)
	if err == nil && (rec.s.Removing || rec.archiving || !rec.s.ArchivedAt.IsZero()) {
		err = fmt.Errorf("%w: thread %s is archived or being removed", ErrFailedPrecondition, a.ThreadID)
	}
	if err != nil {
		m.mu.Unlock()
		return err
	}
	if m.asks == nil {
		m.asks = map[string]*appAsk{}
	}
	ask := &appAsk{AppAsk: a, host: m.askHostLocked(a.ThreadID)}
	m.asks[a.ID] = ask
	host := ask.host
	m.mu.Unlock()

	err = m.writeAppAsk(ctx, a, host)
	m.mu.Lock()
	open := m.asks[a.ID] == ask
	switch {
	case err != nil:
		if open {
			delete(m.asks, a.ID)
		}
	case open:
		ask.shown = true
		m.recommitLocked(a.ThreadID, host)
	}
	m.mu.Unlock()
	if err == nil && !open {
		// Archived, removed or answered while it was written.
		m.closeAppItems(ctx, a.ID, a.ThreadID, host, func(q *Request) { q.State, q.Message = RequestCancelled, askGoneWhy })
		return fmt.Errorf("%w: thread %s is archived or being removed", ErrFailedPrecondition, a.ThreadID)
	}
	return err
}

// ReaskAppAsk puts a before the user again, with its new words: the user's yes came after what
// it was about had changed (request.AskAgain). Its items are pending again, in their place.
func (m *Manager) ReaskAppAsk(ctx context.Context, a AppAsk) error {
	m.mu.Lock()
	rec, err := m.record(a.ThreadID)
	if err == nil && (rec.s.Removing || rec.archiving || !rec.s.ArchivedAt.IsZero()) {
		err = fmt.Errorf("%w: thread %s is archived or being removed", ErrFailedPrecondition, a.ThreadID)
	}
	if err != nil {
		m.mu.Unlock()
		return err
	}
	if m.asks == nil {
		m.asks = map[string]*appAsk{}
	}
	ask := &appAsk{AppAsk: a, host: m.askHostLocked(a.ThreadID), shown: true}
	m.asks[a.ID] = ask
	host := ask.host
	m.mu.Unlock()
	reopen := func(on, requestID string) bool {
		log, err := m.thread(context.WithoutCancel(ctx), on)
		if err != nil {
			return false
		}
		it, ok := log.requestItem(requestID)
		if !ok {
			return false
		}
		w := itemWriter{log: log, save: func(it Item) { m.saveItem(on, it) }}
		_, ok = w.change(it.ID, func(it *Item) {
			fresh := a.request(requestID)
			fresh.PassedUp = it.Request.PassedUp
			it.Request = fresh
		})
		return ok
	}
	if !reopen(a.ThreadID, a.ID) {
		m.mu.Lock()
		delete(m.asks, a.ID)
		m.mu.Unlock()
		return fmt.Errorf("%w: request %s is not on thread %s", ErrNotFound, a.ID, a.ThreadID)
	}
	if host != a.ThreadID && !reopen(host, a.ID+hostedSuffix) {
		// The thread that showed it is another now: it stands there afresh.
		if err := m.writeAppAsk(ctx, a, host); err != nil {
			m.log.Warn("show a request again on the thread above", "request", a.ID, "host", host, "err", err)
		}
	}
	m.mu.Lock()
	m.recommitLocked(a.ThreadID, host)
	m.mu.Unlock()
	return nil
}

// askGoneWhy is on the item of a request that went with its thread.
const askGoneWhy = "withdrawn: the thread was archived or removed"

// writeAppAsk writes a's item on its thread, and on host when that is another one.
func (m *Manager) writeAppAsk(ctx context.Context, a AppAsk, host string) error {
	add := func(thread string, r *Request) error {
		_, err := m.verbItem(ctx, thread, func(Thread) (Item, error) { return Item{Kind: KindPermission, Request: r}, nil },
			func(w itemWriter) (Item, bool) { return w.log.requestItem(r.RequestID) })
		return err
	}
	if err := add(a.ThreadID, a.request(a.ID)); err != nil {
		return err
	}
	if host == a.ThreadID {
		return nil
	}
	r := a.request(a.ID + hostedSuffix)
	t, _ := m.Snapshot().Thread(a.ThreadID)
	r.PassedUp = &PassedUp{From: a.ThreadID, FromName: t.Name, Kind: PassUpPermission, WorkerRequest: a.ID, Auto: true}
	return add(host, r)
}

// requestItem is the item of request id.
func (t *threadLog) requestItem(id string) (Item, bool) {
	t.mu.Lock()
	defer t.mu.Unlock()
	for i := len(t.items) - 1; i >= 0; i-- {
		if r := t.items[i].Request; r != nil && r.RequestID == id {
			return t.items[i], true
		}
	}
	return Item{}, false
}

// SettleAppAsk records the user's answer d on request id: its items say so, and its thread's
// status is its own again.
func (m *Manager) SettleAppAsk(ctx context.Context, id string, d Decision) {
	m.mu.Lock()
	ask, ok := m.asks[id]
	delete(m.asks, id)
	m.mu.Unlock()
	if !ok {
		return
	}
	m.closeAppItems(ctx, id, ask.ThreadID, ask.host, func(q *Request) { resolvePermission(q, d) })
	m.mu.Lock()
	m.recommitLocked(ask.ThreadID, ask.host)
	m.mu.Unlock()
}

// closeAppItems resolves the items of request id with fn, wherever they are.
func (m *Manager) closeAppItems(ctx context.Context, id, thread, host string, fn func(*Request)) {
	resolve := func(on, requestID string) {
		log, err := m.thread(context.WithoutCancel(ctx), on)
		if err != nil {
			return // removed: its log went with it
		}
		if it, ok := log.requestItem(requestID); ok {
			m.changeItem(log, on, it.ID, fn)
		}
	}
	resolve(thread, id)
	if host != thread {
		resolve(host, id+hostedSuffix)
	}
}

// recommitLocked re-applies the shown status of threads ids. Callers hold m.mu.
func (m *Manager) recommitLocked(ids ...string) {
	slices.Sort(ids)
	for _, id := range slices.Compact(ids) {
		if rec, ok := m.recs[id]; ok {
			m.commitLocked(rec, false)
		}
	}
}

// askHostLocked is the thread that shows thread id's requests to the user: the nearest one at
// or above id that is in the sidebar, so not one that is put away. Callers hold m.mu.
func (m *Manager) askHostLocked(id string) string {
	host := id
	for range MaxLineageDepth + 1 {
		rec, ok := m.recs[host]
		if !ok || rec.s.CreatedBy == "" {
			return host
		}
		if up, ok := m.recs[rec.s.CreatedBy]; !ok || up.s.Removing || !up.s.ArchivedAt.IsZero() {
			return host
		}
		host = rec.s.CreatedBy
	}
	return host
}

// oldestAskLocked is the oldest open request that rec shows the user; nil for none, and when
// rec is put away. Callers hold m.mu.
func (m *Manager) oldestAskLocked(rec *record) *appAsk {
	if len(m.asks) == 0 || rec.s.Removing || !rec.s.ArchivedAt.IsZero() {
		return nil
	}
	var oldest *appAsk
	for _, a := range m.asks {
		if a.host == rec.s.ID && a.shown && (oldest == nil || a.At.Before(oldest.At) || a.At.Equal(oldest.At) && a.ID < oldest.ID) {
			oldest = a
		}
	}
	return oldest
}

// reasonLocked is the status reason of the thread that shows a. Callers hold m.mu.
func (m *Manager) reasonLocked(a *appAsk) string {
	r := a.request(a.ID)
	if a.host != a.ThreadID {
		name := ""
		if rec, ok := m.recs[a.ThreadID]; ok {
			name = rec.s.Name
		}
		r.PassedUp = &PassedUp{From: a.ThreadID, FromName: name}
	}
	return requestReason(Item{Kind: KindPermission, Request: r})
}

// asksOf counts the open requests that thread id shows the user. Callers hold m.mu.
func (m *Manager) asksOf(id string) int {
	n := 0
	for _, a := range m.asks {
		if a.host == id && a.shown {
			n++
		}
	}
	return n
}

// asksAbove reports whether thread id waits for the user on a request that a thread above it
// shows. Callers hold m.mu.
func (m *Manager) asksAbove(id string) bool {
	for _, a := range m.asks {
		if a.ThreadID == id && a.host != id && a.shown {
			return true
		}
	}
	return false
}

// AppRunStarted notes that something runs for thread id that will wake it when it ends: the
// thread reads as waiting on it, as on a background shell. AppRunEnded ends that.
func (m *Manager) AppRunStarted(id, requestID string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.appRuns == nil {
		m.appRuns = map[string]map[string]bool{}
	}
	if m.appRuns[id] == nil {
		m.appRuns[id] = map[string]bool{}
	}
	m.appRuns[id][requestID] = true
	m.recommitLocked(id)
}

// AppRunEnded is AppRunStarted's end.
func (m *Manager) AppRunEnded(id, requestID string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	delete(m.appRuns[id], requestID)
	if len(m.appRuns[id]) == 0 {
		delete(m.appRuns, id)
	}
	m.recommitLocked(id)
}

// forgetAppRuns has thread id wait on none of its runs any more (StopWaiting). They go on, and
// still wake it when they end.
func (m *Manager) forgetAppRuns(id string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	delete(m.appRuns, id)
}

// answerAppAsk is Respond for a request of the app's own.
func (m *Manager) answerAppAsk(ctx context.Context, id, requestID string, d Decision) (Item, error) {
	m.mu.Lock()
	hooks := m.appAsks
	ask, ok := m.asks[AppRequestID(requestID)]
	m.mu.Unlock()
	log, err := m.thread(ctx, id)
	if err != nil {
		return Item{}, err
	}
	if !ok || hooks == nil || id != ask.ThreadID && id != ask.host {
		return Item{}, notPending(ErrNotFound, log, id, requestID, "")
	}
	if err := hooks.AnswerAppAsk(ctx, ask.ID, d); err != nil {
		return Item{}, err
	}
	it, _ := log.requestItem(requestID)
	return it, nil
}

// dropAppAsks ends what thread id asked for, before an archive or a removal closes it: a
// command that ends with its shells must not wake it.
func (m *Manager) dropAppAsks(id string) {
	m.mu.Lock()
	hooks := m.appAsks
	delete(m.appRuns, id)
	var gone []appAsk
	for rid, a := range m.asks {
		if a.ThreadID == id {
			gone = append(gone, *a)
			delete(m.asks, rid)
		}
	}
	m.mu.Unlock()
	if hooks != nil {
		hooks.DropAppAsks(m.ctx, id)
	}
	for _, a := range gone {
		m.closeAppItems(m.ctx, a.ID, a.ThreadID, a.host, func(q *Request) { q.State, q.Message = RequestCancelled, askGoneWhy })
		m.mu.Lock()
		m.recommitLocked(a.host)
		m.mu.Unlock()
		m.log.Info("request withdrawn with its thread", "thread", id, "request", a.ID)
	}
}

// rehostAppAsksLocked is the commit hook: once rec is put away, what it showed for a thread
// below it that stays moves to the thread that shows that one now. Callers hold m.mu; the
// items are written off it.
func (m *Manager) rehostAppAsksLocked(rec *record) {
	if len(m.asks) == 0 || m.closed || rec.s.ArchivedAt.IsZero() && !rec.s.Removing {
		return
	}
	var moved []appAsk
	for _, a := range m.asks {
		if a.host != rec.s.ID || a.ThreadID == rec.s.ID {
			continue
		}
		if host := m.askHostLocked(a.ThreadID); host != a.host {
			a.host = host
			moved = append(moved, *a)
		}
	}
	if len(moved) == 0 {
		return
	}
	old := rec.s.ID
	m.wg.Add(1)
	go func() {
		defer m.wg.Done()
		for _, a := range moved {
			if log, err := m.thread(m.ctx, old); err == nil {
				if it, ok := log.requestItem(a.ID + hostedSuffix); ok {
					m.changeItem(log, old, it.ID, func(q *Request) { q.State, q.Message = RequestCancelled, askGoneWhy })
				}
			}
			if err := m.writeAppAsk(m.ctx, a.AppAsk, a.host); err != nil && !errors.Is(err, ErrNotFound) {
				m.log.Warn("show a request on another thread", "request", a.ID, "thread", a.host, "err", err)
			}
			m.mu.Lock()
			m.recommitLocked(a.ThreadID, a.host)
			m.mu.Unlock()
		}
	}()
}

// AppWake is what a thread is woken with once a request of the app's own is over.
type AppWake struct {
	// RequestID is the request; Title the wake's one line and Body what follows it.
	RequestID, Title, Body string
	// Payload is the wake's JSON, for the app's "Woken by" row.
	Payload any
}

// TellAppAsk wakes thread id with w. Like the wake of an answer that a lead passed up it goes
// alone, at once and outside the wake limit: the user caused it, so it cannot loop. sent runs
// once Claude has it.
func (m *Manager) TellAppAsk(id string, w AppWake, sent func(context.Context)) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	rec, err := m.record(id)
	if err != nil {
		return err
	}
	if m.closed || m.subs == nil {
		return ErrClosed
	}
	if rec.s.Removing || rec.archiving || !rec.s.ArchivedAt.IsZero() {
		return fmt.Errorf("%w: thread %s is archived or being removed", ErrFailedPrecondition, id)
	}
	msg := wakeTextMessage(w.Title, w.Payload, w.Body)
	m.subs.mu.Lock()
	defer m.subs.mu.Unlock()
	m.enqueueLocked(id, delivery{sub: cmp.Or(w.RequestID, "request-"+itemSuffix()), msg: func(context.Context) Message { return msg }, after: sent, queued: m.opts.batchClock.Now()})
	return nil
}

// Quoted is s with every line marked as data in a wake's body, so that none of it can pass
// for a line of the app's.
func Quoted(s string) string { return quoted(s) }
