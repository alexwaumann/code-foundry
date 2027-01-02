package main

import (
	"errors"
	"testing"
	"testing/synctest"
	"time"
)

// fakeQuits is a quitGate whose window and app are channels. Its app does not end: a quit or a
// held quit's yes asks shouldQuit on the way, as AppKit asks Wails, and sends what it said.
type fakeQuits struct {
	*quitGate
	asked   chan quitQuestion
	quits   chan bool
	replies chan bool
}

// newFakeQuits waits `wait` for the window to hear, and a second after that.
func newFakeQuits(wait time.Duration) *fakeQuits { return newFakeQuitsAnswering(wait, time.Second) }

func newFakeQuitsAnswering(wait, answerWait time.Duration) *fakeQuits {
	f := &fakeQuits{asked: make(chan quitQuestion, 4), quits: make(chan bool, 4), replies: make(chan bool, 4)}
	f.quitGate = &quitGate{
		emit: func(q quitQuestion) { f.asked <- q },
		quit: func() { f.quits <- f.shouldQuit() },
		// As replyTerminate: a yes runs Wails's method, which asks shouldQuit, through passing.
		reply: func(quit bool) {
			if quit {
				f.passing(func() { quit = f.shouldQuit() })
			}
			f.replies <- quit
		},
		wait:       wait,
		answerWait: answerWait,
		// Longer than both, as quitEndsWait is.
		endsWait:  10 * min(wait, answerWait),
		aliveWait: time.Second,
	}
	return f
}

// onFakeClock runs a test whose window has to speak within a short wait: on a busy Mac the test
// itself would be late, and the gate right to give up on it.
func onFakeClock(t *testing.T, test func(t *testing.T)) {
	t.Helper()
	synctest.Test(t, func(t *testing.T) {
		// The clock stops when the test returns: the gate's last wait runs out before that.
		defer time.Sleep(time.Minute)
		test(t)
	})
}

// asks waits for EventQuit and reports whether it lets the window ask.
func (f *fakeQuits) asks(t *testing.T) bool {
	t.Helper()
	return f.question(t).Asks
}

// question waits for EventQuit.
func (f *fakeQuits) question(t *testing.T) quitQuestion {
	t.Helper()
	select {
	case q := <-f.asked:
		return q
	case <-time.After(time.Second):
		t.Fatal("the window was not asked")
		return quitQuestion{}
	}
}

// replied waits for the reply to a held quit.
func (f *fakeQuits) replied(t *testing.T) bool {
	t.Helper()
	select {
	case quit := <-f.replies:
		return quit
	case <-time.After(time.Second):
		t.Fatal("the held quit had no reply")
		return false
	}
}

// quitsAgain waits for the app to quit, and checks that the quit was let through on its way.
func (f *fakeQuits) quitsAgain(t *testing.T) {
	t.Helper()
	select {
	case through := <-f.quits:
		if !through {
			t.Fatal("the quit was stopped on its way")
		}
	case <-time.After(time.Second):
		t.Fatal("the app did not quit")
	}
}

// still checks that nothing more happens for a while: no question, no quit.
func (f *fakeQuits) still(t *testing.T) {
	t.Helper()
	select {
	case q := <-f.asked:
		t.Fatalf("the window was asked again (%+v)", q)
	case <-f.quits:
		t.Fatal("the app quit")
	case quit := <-f.replies:
		t.Fatalf("the held quit had a reply (%v)", quit)
	case <-time.After(50 * time.Millisecond):
	}
}

func TestQuitGoesAtOnceWithNothingOfTheWindows(t *testing.T) {
	f := newFakeQuits(time.Second)
	if !f.shouldQuit() {
		t.Fatal("a quit with nothing of the window's own waited")
	}
	f.setAsks(true, false)
	f.setAsks(false, false)
	if !f.shouldQuit() {
		t.Fatal("a quit after the window's text was handed in waited")
	}
	f.still(t)
}

func TestQuitThatMacOSSendsWithAReasonGoesAtOnce(t *testing.T) {
	f := newFakeQuits(time.Second)
	reason := uint32(0x726c676f) // kAEReallyLogOut, 'rlgo'
	f.reason = func() uint32 { return reason }
	f.setAsks(true, false)
	if !f.shouldQuit() {
		t.Fatal("a log out with text of the window's own waited")
	}
	f.still(t)
	reason = 0
	if f.shouldQuit() {
		t.Fatal("⌘Q with text of the window's own went at once")
	}
	f.asks(t)
}

func TestQuitAsksTheWindowOnceAndGoesOnItsYes(t *testing.T) {
	f := newFakeQuits(time.Second)
	f.setAsks(true, false)
	if f.shouldQuit() {
		t.Fatal("a quit with text of the window's own went at once")
	}
	if !f.asks(t) {
		t.Fatal("a quit did not let the window ask")
	}
	f.heard()
	// ⌘Q again, or the window's close, while the window asks: the same question.
	if f.shouldQuit() {
		t.Fatal("a second quit went while the first was asked")
	}
	f.still(t)
	f.answered(true)
	f.quitsAgain(t)
	// The app did not end (the fake's never does): the next quit asks again.
	if f.shouldQuit() {
		t.Fatal("a quit after one that did not end the app went unasked")
	}
	f.asks(t)
}

func TestQuitStaysOnKeepEditingAndAsksAgainNextTime(t *testing.T) {
	f := newFakeQuits(time.Second)
	f.setAsks(true, false)
	f.shouldQuit()
	f.asks(t)
	f.heard()
	f.answered(false)
	f.still(t)
	if f.shouldQuit() {
		t.Fatal("the next quit went without asking")
	}
	f.asks(t)
}

func TestQuitGoesWhenTheWindowDoesNotHear(t *testing.T) {
	f := newFakeQuits(20 * time.Millisecond)
	f.setAsks(true, false)
	f.shouldQuit()
	f.asks(t)
	f.quitsAgain(t)
	// Its answer, late, changes nothing.
	f.answered(false)
	f.still(t)
}

func TestQuitWaitsForTheUsersAnswerOnceTheWindowAsks(t *testing.T) {
	onFakeClock(t, func(t *testing.T) {
		f := newFakeQuitsAnswering(20*time.Millisecond, 20*time.Millisecond)
		f.setAsks(true, false)
		f.shouldQuit()
		f.asks(t)
		f.heard()
		f.questioned()
		time.Sleep(60 * time.Millisecond)
		f.still(t)
		f.answered(true)
		f.quitsAgain(t)
	})
}

func TestQuitGoesWhenTheWindowHeardButStops(t *testing.T) {
	f := newFakeQuitsAnswering(time.Second, 20*time.Millisecond)
	f.setAsks(true, false)
	f.shouldQuit()
	f.asks(t)
	f.heard()
	f.quitsAgain(t)
	// Its answer, late, changes nothing.
	f.answered(false)
	f.still(t)
}

func TestQuitAnsweredInTimeIsNotAnsweredAgain(t *testing.T) {
	onFakeClock(t, func(t *testing.T) {
		f := newFakeQuitsAnswering(time.Second, 20*time.Millisecond)
		f.setAsks(true, false)
		f.shouldQuit()
		f.asks(t)
		f.heard()
		f.answered(false)
		// Keep editing holds after the wait has passed.
		time.Sleep(60 * time.Millisecond)
		f.still(t)
	})
}

func TestQuitLetsEverythingGoOnceShuttingDown(t *testing.T) {
	f := newFakeQuits(time.Second)
	f.setAsks(true, false)
	f.shuttingDown()
	if !f.shouldQuit() {
		t.Fatal("the window's close while the app quits was stopped")
	}
	f.still(t)
}

func TestRelaunchHandsInWithoutAQuestion(t *testing.T) {
	ran := 0
	run := func() error { ran++; return nil }

	f := newFakeQuits(time.Second)
	f.relaunchWith(run)
	f.quitsAgain(t)
	if ran != 1 {
		t.Fatalf("relaunch ran %d times with nothing of the window's own, want 1", ran)
	}

	f = newFakeQuits(time.Second)
	f.setAsks(true, false)
	f.relaunchWith(run)
	if f.asks(t) {
		t.Fatal("a relaunch let the window ask")
	}
	f.heard()
	f.answered(true)
	f.quitsAgain(t)
	if ran != 2 {
		t.Fatalf("relaunch ran %d times, want 2", ran)
	}
}

func TestRelaunchGoesWhenTheWindowHeardButStops(t *testing.T) {
	ran := 0
	f := newFakeQuitsAnswering(time.Second, 20*time.Millisecond)
	f.setAsks(true, false)
	f.relaunchWith(func() error { ran++; return nil })
	f.asks(t)
	f.heard()
	f.quitsAgain(t)
	if ran != 1 {
		t.Fatalf("relaunch ran %d times, want 1", ran)
	}
}

func TestRelaunchThatCannotStartKeepsTheApp(t *testing.T) {
	f := newFakeQuits(time.Second)
	f.relaunchWith(func() error { return errors.New("no shell") })
	f.still(t)
	f.setAsks(true, false)
	if f.shouldQuit() {
		t.Fatal("a quit after a failed relaunch went without asking")
	}
	f.asks(t)
}
