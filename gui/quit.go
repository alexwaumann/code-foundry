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
// goes at once, as before.
//
// A log out, a restart or a shutdown ends the daemon too, which macOS stops with the rest of the
// session: then the text the daemon holds goes as well. So while the window has text of its own
// or the daemon holds some, or the window could not read what it holds, such a quit is held
// (NSTerminateLater, terminate_darwin.m) and the window asks once about all of it, as before the
// daemon restarts; Cancel calls the log out off. A window that does not ask in time calls it off
// too, which keeps the text: ⌘Q stays the way out of a window that hangs. "Quit all
// applications" leaves the daemon running and asks as ⌘Q does, but is held too, as a no would
// call it off.

// EventQuit asks the window before the app quits (quitQuestion). The answers are
// AppService.QuitHeard, QuitFront, QuitStillAsking and QuitAnswered.
const EventQuit = "app:quit"

// quitQuestion is EventQuit's data.
type quitQuestion struct {
	// Asks is whether the window may ask the user: a relaunch's may not, as the window asked
	// before it, or the CLI asked for it, which asks nobody.
	Asks bool `json:"asks"`
	// Ends is what a quit that macOS sends ends, for the window's question: "logout", "restart"
	// or "shutdown", which end the daemon's text too; "" for every other quit.
	Ends string `json:"ends"`
}

// quitHeardWait bounds the wait for the window to hear EventQuit. A window that does not (its
// page stuck or gone) hands nothing in, and the app quits.
const quitHeardWait = 2 * time.Second

// quitAnswerWait bounds the wait, once the window heard, for its answer or its first question: it
// waits a second for its pages, so one that stops on the way holds up no quit, relaunch or log
// out. A question the user is reading is theirs, and is waited for.
const quitAnswerWait = 3 * time.Second

// quitEndsWait bounds the wait, from when a held quit that ends the daemon's text came, for the
// window to hear it and ask: at the end of a session the Mac is busy, and the window's question
// comes later than ⌘Q's. Past it the quit is called off, which keeps the text: macOS itself calls
// a log out off when an app has not replied after 45 seconds (Daemons and Services Programming
// Guide, "Terminating Processes").
const quitEndsWait = 10 * time.Second

// quitAliveWait bounds the wait for the window's word that it still asks (QuitStillAsking, every
// second) while a held quit waits for the user: a window whose script died with the question on
// screen can no longer answer, and the held quit is called off, which keeps the daemon's text.
const quitAliveWait = 3 * time.Second

// The reasons macOS gives a quit Apple event (kAEQuitReason).
const (
	reasonLogOut       = 'l'<<24 | 'o'<<16 | 'g'<<8 | 'o' // kAELogOut
	reasonReallyLogOut = 'r'<<24 | 'l'<<16 | 'g'<<8 | 'o' // kAEReallyLogOut
	reasonShowRestart  = 'r'<<24 | 'r'<<16 | 's'<<8 | 't' // kAEShowRestartDialog
	reasonRestart      = 'r'<<24 | 'e'<<16 | 's'<<8 | 't' // kAERestart
	reasonShowShutdown = 'r'<<24 | 's'<<16 | 'd'<<8 | 'n' // kAEShowShutdownDialog
	reasonShutDown     = 's'<<24 | 'h'<<16 | 'u'<<8 | 't' // kAEShutDown
	reasonQuitAll      = 'q'<<24 | 'u'<<16 | 'i'<<8 | 'a' // kAEQuitAll
)

// quitEnds is what a quit with `reason` ends (quitQuestion.Ends), and whether it is held while
// there is text to ask about: a log out, a restart or a shutdown ends the daemon too; "quit all
// applications" ends only the app, as ⌘Q does.
func quitEnds(reason uint32) (ends string, holds bool) {
	switch reason {
	case reasonLogOut, reasonReallyLogOut:
		return "logout", true
	case reasonShowRestart, reasonRestart:
		return "restart", true
	case reasonShowShutdown, reasonShutDown:
		return "shutdown", true
	case reasonQuitAll:
		return "", true
	}
	return "", false
}

// quitGate decides whether a quit goes now or asks the window first.
type quitGate struct {
	// emit sends EventQuit. It is called on a goroutine of its own: shouldQuit runs on the main
	// thread, which the window's answer may need.
	emit func(quitQuestion)
	// quit quits the app again, which shouldQuit then lets through.
	quit func()
	// reply ends a held quit: true lets it go, false calls it off. It must reach the main thread
	// through Wails's Invoke (CFRunLoopPerformBlock in the common modes), which runs while AppKit
	// holds the quit in its modal panel mode, also when the quit came inside a block of the main
	// dispatch queue, which then waits for the reply. A yes runs Wails's own method there, which
	// asks shouldQuit: it does so through passing.
	reply func(quit bool)
	// wait bounds the wait to be heard, answerWait the wait after it, endsWait both for a held
	// quit that ends the daemon's text, and aliveWait the wait between the window's words while it
	// asks about a held quit (quitHeardWait, quitAnswerWait, quitEndsWait, quitAliveWait). All are
	// Go timers, so that a main thread that is stuck stops none of them.
	wait, answerWait, endsWait, aliveWait time.Duration

	mu sync.Mutex
	// asks is the window's last word: it has text that only it or a page has.
	asks bool
	// held is the window's last word that the daemon holds unsaved text, as it last heard.
	held bool
	// allowed lets every quit through: Wails shuts the app down (shuttingDown), which ends it.
	allowed bool
	// through lets every quit through while a quit that the window answered yes to is on its way
	// (passing): AppKit asks Wails, and so shouldQuit, on the way.
	through int
	// asking is the question out to the window, until it answers or does not hear it.
	asking *quitAsk
	// relaunch runs once a relaunch's quit is let through, before the app quits; when it
	// fails the app stays.
	relaunch func() error
	// reason is the reason of the quit Apple event being handled, or 0 (quitReason).
	reason func() uint32
}

// quitAsk is one question out to the window: heard once it reached the window, asking once the
// window asks the user, alive each time the window says it still does. held: the quit is held,
// and the answer is a reply; ends is what the held quit ends (quitQuestion.Ends), endsAsked
// whether the question out asks about that, and endsSince when the held quit that ends it came.
type quitAsk struct {
	heard, asking chan struct{}
	alive         chan struct{}
	held          bool
	ends          string
	endsAsked     bool
	endsSince     time.Time
}

// shouldQuit is the app's ShouldQuit, and is asked before the window closes: true lets the quit
// go now. False when it asked the window, which quits the app again once it answers yes.
//
// A quit that macOS sends with a reason goes at once here: Wails answers a no with
// NSTerminateCancel, which would call a log out off rather than hold it. One with text to ask
// about is held before it gets here (holds).
func (q *quitGate) shouldQuit() bool {
	if q.reason != nil && q.reason() != 0 {
		return true
	}
	return q.ask(quitQuestion{Asks: true})
}

// holds is asked, on the main thread, before Wails's own applicationShouldTerminate:, about a
// quit that macOS sends with `reason`: true holds it (NSTerminateLater) and asks the window, whose
// answer is the reply. False leaves it to Wails, and so to shouldQuit, which lets it go.
func (q *quitGate) holds(reason uint32) bool {
	ends, holds := quitEnds(reason)
	if !holds || q.reply == nil {
		return false
	}
	q.mu.Lock()
	defer q.mu.Unlock()
	if q.allowed {
		return false
	}
	if a := q.asking; a != nil {
		// A question is out already (⌘Q's, or a relaunch's): its answer is the reply, after a
		// question about the daemon's text on its yes (letGo). AppKit asks nothing more while a
		// quit is held, so no second one comes here.
		a.held, a.ends = true, ends
		if ends != "" {
			a.endsSince = time.Now()
		}
		return true
	}
	if q.through > 0 {
		// ⌘Q's yes, or a relaunch's, is on its way to quit the app: it answered for the window's
		// text, but not for the daemon's, which this quit ends. AppKit then takes ⌘Q's quit as
		// part of this one, whose answer ends both.
		if ends == "" || !q.held {
			return false
		}
		q.start(quitQuestion{Asks: true, Ends: ends}, true)
		return true
	}
	if !q.asks && (ends == "" || !q.held) {
		return false
	}
	q.start(quitQuestion{Asks: true, Ends: ends}, true)
	return true
}

// ask asks the window first when it has text of its own. A quit that comes while one is asked
// waits for that answer.
func (q *quitGate) ask(question quitQuestion) bool {
	q.mu.Lock()
	defer q.mu.Unlock()
	if q.allowed || q.through > 0 || (!q.asks && q.asking == nil) {
		return true
	}
	if q.asking == nil {
		q.start(question, false)
	}
	return false
}

// start sends `question` to the window, with q.mu held, and bounds it.
func (q *quitGate) start(question quitQuestion, held bool) {
	a := &quitAsk{heard: make(chan struct{}), asking: make(chan struct{}), alive: make(chan struct{}, 1), held: held, ends: question.Ends, endsAsked: question.Ends != ""}
	if held && question.Ends != "" {
		a.endsSince = time.Now()
	}
	q.asking = a
	go q.emit(question)
	go q.wait4(a)
}

// wait4 bounds the question `a`: the window that does not hear it, or heard it and neither
// answers nor asks, holds nothing up, and the quit goes. A held quit that ends the daemon's text
// waits longer (endsWait), and is then called off, which keeps that text. Once the window asks,
// the user's answer is waited for; a held quit stops waiting when the window stops saying that it
// still asks, and is called off. An answer that came meanwhile has ended a, and each answer here
// does nothing.
func (q *quitGate) wait4(a *quitAsk) {
	if !q.waitFor(a, a.heard, q.wait) || !q.waitFor(a, a.asking, q.answerWait) {
		return
	}
	for {
		select {
		case <-a.alive:
		case <-time.After(q.aliveWait):
			if q.isHeld(a) {
				q.answer(a, false)
				return
			}
		}
		if !q.isAsking(a) {
			return
		}
	}
}

// waitFor waits up to `wait` for `c` of the question `a`, and whether it came. When it does not,
// the quit goes, unless it is held and ends the daemon's text, which a log out that joined the
// question may make it meanwhile (holds): that one waits on until endsWait from when it came, and
// is then called off.
func (q *quitGate) waitFor(a *quitAsk, c chan struct{}, wait time.Duration) bool {
	timer := time.NewTimer(wait)
	defer timer.Stop()
	select {
	case <-c:
		return true
	case <-timer.C:
	}
	since, ends := q.endsSince(a)
	if !ends {
		q.answer(a, true)
		return false
	}
	timer.Reset(time.Until(since.Add(q.endsWait)))
	select {
	case <-c:
		return true
	case <-timer.C:
		q.answer(a, false)
		return false
	}
}

// endsSince is whether `a` ends a held quit that ends the daemon's text, and when that came.
func (q *quitGate) endsSince(a *quitAsk) (time.Time, bool) {
	q.mu.Lock()
	defer q.mu.Unlock()
	return a.endsSince, a.held && a.ends != ""
}

// isHeld is whether `a` ends a held quit, which can become so after it was asked (holds).
func (q *quitGate) isHeld(a *quitAsk) bool {
	q.mu.Lock()
	defer q.mu.Unlock()
	return a.held
}

// isAsking is whether `a` is still the question out to the window.
func (q *quitGate) isAsking(a *quitAsk) bool {
	q.mu.Lock()
	defer q.mu.Unlock()
	return q.asking == a
}

// relaunchWith quits the app as a relaunch: the window hands in what it has but asks nothing;
// then run, and the app quits.
func (q *quitGate) relaunchWith(run func() error) {
	q.mu.Lock()
	q.relaunch = run
	q.mu.Unlock()
	if q.ask(quitQuestion{}) {
		q.letGo(nil, true)
	}
}

// setAsks is the window's word on whether it has text of its own, and whether the daemon holds
// unsaved text as it last heard.
func (q *quitGate) setAsks(asks, held bool) {
	q.mu.Lock()
	defer q.mu.Unlock()
	q.asks, q.held = asks, held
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
// False when no question is out, as when the window comes to it after its quit was called off
// or went: it then asks nothing.
func (q *quitGate) questioned() bool {
	q.mark(func(a *quitAsk) chan struct{} { return a.heard })
	return q.mark(func(a *quitAsk) chan struct{} { return a.asking })
}

// stillAsking is the window's word, every second while its question is on screen, that it can
// still answer.
func (q *quitGate) stillAsking() {
	q.mu.Lock()
	defer q.mu.Unlock()
	if a := q.asking; a != nil {
		select {
		case a.alive <- struct{}{}:
		default:
		}
	}
}

// mark closes one of the question's channels, once, and says whether a question is out.
func (q *quitGate) mark(of func(*quitAsk) chan struct{}) bool {
	q.mu.Lock()
	defer q.mu.Unlock()
	a := q.asking
	if a == nil {
		return false
	}
	c := of(a)
	select {
	case <-c:
	default:
		close(c)
	}
	return true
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
	q.letGo(a, quit)
}

// letGo ends a question: a held quit gets its reply, once; else the app quits, after a
// relaunch's run, or stays as it is.
func (q *quitGate) letGo(a *quitAsk, quit bool) {
	q.mu.Lock()
	held := a != nil && a.held
	run := q.relaunch
	q.relaunch = nil
	if held && quit && a.ends != "" && !a.endsAsked && q.held {
		// The yes was to ⌘Q's question or a relaunch's, which leave the daemon running: what
		// the held quit ends, the daemon's text with it, is asked about before it goes.
		if b := q.asking; b != nil {
			b.held, b.ends, b.endsSince = true, a.ends, time.Now()
		} else {
			q.start(quitQuestion{Asks: true, Ends: a.ends}, true)
		}
		q.mu.Unlock()
		return
	}
	q.mu.Unlock()
	if held {
		// A relaunch that was asked when the held quit came does not start: the app ends anyway.
		q.reply(quit)
		return
	}
	if !quit || (run != nil && run() != nil) {
		return
	}
	q.passing(q.quit)
}

// passing runs `quit`, which quits the app or says yes to a held quit, and lets every quit
// through meanwhile: AppKit asks Wails, and so shouldQuit, on the way. A quit that goes ends the
// process: AppKit exits inside terminate:, or after a held quit's yes, which Wails's shutdown
// precedes (shuttingDown). One that does not end it, such as ⌘Q's quit that a held log out took
// as part of itself and that was called off with it, lets nothing through afterwards: the next
// quit asks again, rather than go with the text unasked.
func (q *quitGate) passing(quit func()) {
	q.mu.Lock()
	q.through++
	q.mu.Unlock()
	defer func() {
		q.mu.Lock()
		q.through--
		q.mu.Unlock()
	}()
	quit()
}
