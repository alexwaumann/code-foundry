package main

import (
	"sync"
	"time"
)

// Quitting the app leaves the daemon running, and with it the unsaved text it holds: a quit only
// has to keep what the window or its pages have alone, such as what was typed a moment ago in a
// page that has not handed it in yet. While the window says it has such text (AppService.
// SetQuitAsks), a quit asks it first: ⌘Q, the menu bar's Quit, the Dock's, closing the window
// (which quits the app unless the menu bar keeps it), and a relaunch. The window has its pages
// hand the text in, waits for them up to a second, asks about what is still theirs alone, as
// before a tab closes, and answers (frontend/src/stores/quitFirst.ts). With no such text a quit
// goes at once, as before. So does one that macOS sends for a log out, a restart or a shutdown
// (shouldQuit).

// EventQuit asks the window before the app quits. Its data is whether the window may ask the
// user: a relaunch's may not, as the window asked before it, or the CLI asked for it, which
// asks nobody. The answers are AppService.QuitHeard and AppService.QuitAnswered.
const EventQuit = "app:quit"

// quitHeardWait bounds the wait for the window to hear EventQuit. A window that does not (its
// page stuck or gone) hands nothing in, and the app quits.
const quitHeardWait = 2 * time.Second

// quitAnswerWait bounds the wait, once the window heard, for its answer or its first question: it
// waits a second for its pages, so one that stops on the way holds up no quit, relaunch or log
// out. A question the user is reading is theirs, and is waited for.
const quitAnswerWait = 3 * time.Second

// quitGate decides whether a quit goes now or asks the window first.
type quitGate struct {
	// emit sends EventQuit. It is called on a goroutine of its own: shouldQuit runs on the main
	// thread, which the window's answer may need.
	emit func(asks bool)
	// quit quits the app again, which shouldQuit then lets through.
	quit func()
	// wait bounds the wait to be heard, and answerWait the wait after it (quitHeardWait,
	// quitAnswerWait).
	wait, answerWait time.Duration

	mu sync.Mutex
	// asks is the window's last word: it has text that only it or a page has.
	asks bool
	// allowed lets every quit through: the window answered yes, or the app is quitting anyway.
	allowed bool
	// asking is the question out to the window, until it answers or does not hear it.
	asking *quitAsk
	// relaunch runs once a relaunch's quit is let through, before the app quits; when it
	// fails the app stays.
	relaunch func() error
	// reason is the reason of the quit Apple event being handled, or 0 (quitReason).
	reason func() uint32
}

// quitAsk is one question out to the window: heard once it reached the window, asking once the
// window asks the user.
type quitAsk struct{ heard, asking chan struct{} }

// shouldQuit is the app's ShouldQuit, and is asked before the window closes: true lets the quit
// go now. False when it asked the window, which quits the app again once it answers yes.
//
// A quit that macOS sends with a reason (a log out, restart or shutdown, or a quit of every app)
// goes at once, as it did before the window was asked: Wails answers a no with NSTerminateCancel,
// which would call a log out off rather than hold it.
func (q *quitGate) shouldQuit() bool {
	if q.reason != nil && q.reason() != 0 {
		return true
	}
	return q.ask(true)
}

// ask asks the window first when it has text of its own. A quit that comes while one is asked
// waits for that answer.
func (q *quitGate) ask(asks bool) bool {
	q.mu.Lock()
	defer q.mu.Unlock()
	if q.allowed || (!q.asks && q.asking == nil) {
		return true
	}
	if q.asking != nil {
		return false
	}
	a := &quitAsk{heard: make(chan struct{}), asking: make(chan struct{})}
	q.asking = a
	go q.emit(asks)
	go func() {
		select {
		case <-a.heard:
		case <-time.After(q.wait):
			q.answer(a, true)
			return
		}
		select {
		case <-a.asking:
		case <-time.After(q.answerWait):
			// An answer that came meanwhile has ended a, and this does nothing.
			q.answer(a, true)
		}
	}()
	return false
}

// relaunchWith quits the app as a relaunch: the window hands in what it has but asks nothing;
// then run, and the app quits.
func (q *quitGate) relaunchWith(run func() error) {
	q.mu.Lock()
	q.relaunch = run
	q.mu.Unlock()
	if q.ask(false) {
		q.letGo(true)
	}
}

// setAsks is the window's word on whether it has text of its own.
func (q *quitGate) setAsks(asks bool) {
	q.mu.Lock()
	defer q.mu.Unlock()
	q.asks = asks
}

// shuttingDown lets everything through: the app is quitting, whoever asked, and closes its
// window.
func (q *quitGate) shuttingDown() {
	q.mu.Lock()
	defer q.mu.Unlock()
	q.allowed = true
}

// heard is the window's word that EventQuit reached it: it hands in, then answers or asks.
func (q *quitGate) heard() { q.mark(func(a *quitAsk) chan struct{} { return a.heard }) }

// questioned is the window's word that it asks the user: its answer may take a question's time.
func (q *quitGate) questioned() {
	q.mark(func(a *quitAsk) chan struct{} { return a.heard })
	q.mark(func(a *quitAsk) chan struct{} { return a.asking })
}

// mark closes one of the question's channels, once.
func (q *quitGate) mark(of func(*quitAsk) chan struct{}) {
	q.mu.Lock()
	defer q.mu.Unlock()
	if a := q.asking; a != nil {
		c := of(a)
		select {
		case <-c:
		default:
			close(c)
		}
	}
}

// answered is the window's answer: true quits the app, false keeps it.
func (q *quitGate) answered(quit bool) {
	q.mu.Lock()
	a := q.asking
	q.mu.Unlock()
	if a != nil {
		q.answer(a, quit)
	}
}

func (q *quitGate) answer(a *quitAsk, quit bool) {
	q.mu.Lock()
	if q.asking != a {
		q.mu.Unlock()
		return
	}
	q.asking = nil
	q.mu.Unlock()
	q.letGo(quit)
}

// letGo ends a question: the app quits, after a relaunch's run, or stays as it is.
func (q *quitGate) letGo(quit bool) {
	q.mu.Lock()
	run := q.relaunch
	q.relaunch = nil
	q.mu.Unlock()
	if !quit || (run != nil && run() != nil) {
		return
	}
	q.mu.Lock()
	q.allowed = true
	q.mu.Unlock()
	q.quit()
}
