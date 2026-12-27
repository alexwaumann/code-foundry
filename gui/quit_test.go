package main

import (
	"errors"
	"testing"
	"time"
)

// fakeQuits is a quitGate whose window and app are channels.
type fakeQuits struct {
	*quitGate
	asked chan bool
	quits chan struct{}
}

// newFakeQuits waits `wait` for the window to hear, and a second after that.
func newFakeQuits(wait time.Duration) *fakeQuits { return newFakeQuitsAnswering(wait, time.Second) }

func newFakeQuitsAnswering(wait, answerWait time.Duration) *fakeQuits {
	f := &fakeQuits{asked: make(chan bool, 4), quits: make(chan struct{}, 4)}
	f.quitGate = &quitGate{
		emit:       func(asks bool) { f.asked <- asks },
		quit:       func() { f.quits <- struct{}{} },
		wait:       wait,
		answerWait: answerWait,
	}
	return f
}

// asks waits for EventQuit and reports whether it lets the window ask.
func (f *fakeQuits) asks(t *testing.T) bool {
	t.Helper()
	select {
	case asks := <-f.asked:
		return asks
	case <-time.After(time.Second):
		t.Fatal("the window was not asked")
		return false
	}
}

func (f *fakeQuits) quitsAgain(t *testing.T) {
	t.Helper()
	select {
	case <-f.quits:
	case <-time.After(time.Second):
		t.Fatal("the app did not quit")
	}
}

// still checks that nothing more happens for a while: no question, no quit.
func (f *fakeQuits) still(t *testing.T) {
	t.Helper()
	select {
	case asks := <-f.asked:
		t.Fatalf("the window was asked again (asks %v)", asks)
	case <-f.quits:
		t.Fatal("the app quit")
	case <-time.After(50 * time.Millisecond):
	}
}

func TestQuitGoesAtOnceWithNothingOfTheWindows(t *testing.T) {
	f := newFakeQuits(time.Second)
	if !f.shouldQuit() {
		t.Fatal("a quit with nothing of the window's own waited")
	}
	f.setAsks(true)
	f.setAsks(false)
	if !f.shouldQuit() {
		t.Fatal("a quit after the window's text was handed in waited")
	}
	f.still(t)
}

func TestQuitThatMacOSSendsWithAReasonGoesAtOnce(t *testing.T) {
	f := newFakeQuits(time.Second)
	reason := uint32(0x726c676f) // kAEReallyLogOut, 'rlgo'
	f.reason = func() uint32 { return reason }
	f.setAsks(true)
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
	f.setAsks(true)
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
	if !f.shouldQuit() {
		t.Fatal("the quit the window let go was stopped")
	}
}

func TestQuitStaysOnKeepEditingAndAsksAgainNextTime(t *testing.T) {
	f := newFakeQuits(time.Second)
	f.setAsks(true)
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
	f.setAsks(true)
	f.shouldQuit()
	f.asks(t)
	f.quitsAgain(t)
	// Its answer, late, changes nothing.
	f.answered(false)
	if !f.shouldQuit() {
		t.Fatal("a quit after the window did not hear was stopped")
	}
}

func TestQuitWaitsForTheUsersAnswerOnceTheWindowAsks(t *testing.T) {
	f := newFakeQuitsAnswering(20*time.Millisecond, 20*time.Millisecond)
	f.setAsks(true)
	f.shouldQuit()
	f.asks(t)
	f.heard()
	f.questioned()
	time.Sleep(60 * time.Millisecond)
	f.still(t)
	f.answered(true)
	f.quitsAgain(t)
}

func TestQuitGoesWhenTheWindowHeardButStops(t *testing.T) {
	f := newFakeQuitsAnswering(time.Second, 20*time.Millisecond)
	f.setAsks(true)
	f.shouldQuit()
	f.asks(t)
	f.heard()
	f.quitsAgain(t)
	// Its answer, late, changes nothing.
	f.answered(false)
	if !f.shouldQuit() {
		t.Fatal("a quit after the window stopped was stopped")
	}
}

func TestQuitAnsweredInTimeIsNotAnsweredAgain(t *testing.T) {
	f := newFakeQuitsAnswering(time.Second, 20*time.Millisecond)
	f.setAsks(true)
	f.shouldQuit()
	f.asks(t)
	f.heard()
	f.answered(false)
	// Keep editing holds after the wait has passed.
	time.Sleep(60 * time.Millisecond)
	f.still(t)
}

func TestQuitLetsEverythingGoOnceShuttingDown(t *testing.T) {
	f := newFakeQuits(time.Second)
	f.setAsks(true)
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
	f.setAsks(true)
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
	f.setAsks(true)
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
	f.setAsks(true)
	if f.shouldQuit() {
		t.Fatal("a quit after a failed relaunch went without asking")
	}
	f.asks(t)
}
