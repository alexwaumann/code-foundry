package main

import (
	"testing"
	"time"
)

func TestHeldQuitByReasonAndText(t *testing.T) {
	for _, tc := range []struct {
		name       string
		reason     uint32
		asks, held bool
		holds      bool
		ends       string
	}{
		{name: "log out, the window's own text", reason: reasonLogOut, asks: true, holds: true, ends: "logout"},
		{name: "really log out, the daemon's text", reason: reasonReallyLogOut, held: true, holds: true, ends: "logout"},
		{name: "restart, the daemon's text", reason: reasonRestart, held: true, holds: true, ends: "restart"},
		{name: "restart dialog, both", reason: reasonShowRestart, asks: true, held: true, holds: true, ends: "restart"},
		{name: "shutdown, the daemon's text", reason: reasonShutDown, held: true, holds: true, ends: "shutdown"},
		{name: "shutdown dialog, the window's own text", reason: reasonShowShutdown, asks: true, holds: true, ends: "shutdown"},
		{name: "log out with nothing unsaved goes at once", reason: reasonLogOut},
		{name: "quit all, the window's own text", reason: reasonQuitAll, asks: true, holds: true},
		// The daemon keeps running, and its text with it.
		{name: "quit all, the daemon's text goes at once", reason: reasonQuitAll, held: true},
		{name: "a reason it does not know goes at once", reason: 'x'<<24 | 'y'<<16 | 'z'<<8 | 'w', asks: true, held: true},
		{name: "no reason is shouldQuit's", reason: 0, asks: true, held: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := newFakeQuits(time.Second)
			f.setAsks(tc.asks, tc.held)
			if got := f.holds(tc.reason); got != tc.holds {
				t.Fatalf("holds = %v, want %v", got, tc.holds)
			}
			if !tc.holds {
				f.still(t)
				return
			}
			if q := f.question(t); q != (quitQuestion{Asks: true, Ends: tc.ends}) {
				t.Fatalf("question = %+v, want asks and ends %q", q, tc.ends)
			}
		})
	}
}

func TestHeldQuitGoesOnTheWindowsYes(t *testing.T) {
	f := newFakeQuits(time.Second)
	f.setAsks(false, true)
	if !f.holds(reasonLogOut) {
		t.Fatal("a log out with the daemon's text went at once")
	}
	f.question(t)
	f.questioned()
	f.answered(true)
	// Wails's own method, which the reply runs, is let through; the app does not quit again.
	if !f.replied(t) {
		t.Fatal("a yes called the log out off, or Wails's method was stopped")
	}
	f.still(t)
	// An app that lives on after the yes (the fake's, or one that Wails's method kept) lets
	// nothing through: the next log out asks again.
	if !f.holds(reasonLogOut) {
		t.Fatal("a log out after one that did not end the app went unasked")
	}
	f.question(t)
}

// A log out comes while ⌘Q's yes is on its way: AppKit holds it and takes ⌘Q's quit as part of
// it. ⌘Q's yes was about the window's text, so the log out asks about the daemon's; Cancel calls
// both off, and the next quit asks again.
func TestHeldQuitWhileAQuitGoesAsksAndCancelLetsNothingThrough(t *testing.T) {
	f := newFakeQuits(time.Second)
	f.setAsks(true, true)
	held := false
	f.quit = func() {
		held = f.holds(reasonLogOut)
		f.quits <- f.shouldQuit()
	}
	f.shouldQuit()
	f.question(t)
	f.questioned()
	f.answered(true)
	f.quitsAgain(t)
	if !held {
		t.Fatal("a log out while ⌘Q's yes was on its way went without asking about the daemon's text")
	}
	if q := f.question(t); q != (quitQuestion{Asks: true, Ends: "logout"}) {
		t.Fatalf("question = %+v, want the log out's", q)
	}
	f.questioned()
	f.answered(false)
	if f.replied(t) {
		t.Fatal("Cancel let the log out go")
	}
	f.still(t)
	if f.shouldQuit() {
		t.Fatal("⌘Q after the log out was called off went unasked")
	}
	f.question(t)
}

// "Quit all applications" while ⌘Q's yes is on its way ends the app alone, which that yes
// answered for: it goes.
func TestQuitAllWhileAQuitGoesGoes(t *testing.T) {
	f := newFakeQuits(time.Second)
	f.setAsks(true, true)
	held := true
	f.quit = func() {
		held = f.holds(reasonQuitAll)
		f.quits <- f.shouldQuit()
	}
	f.shouldQuit()
	f.question(t)
	f.questioned()
	f.answered(true)
	f.quitsAgain(t)
	if held {
		t.Fatal("quit all while ⌘Q's yes was on its way was held")
	}
	f.still(t)
}

func TestHeldQuitCancelledAsksAgainNextTime(t *testing.T) {
	f := newFakeQuits(time.Second)
	f.setAsks(true, false)
	f.holds(reasonShutDown)
	f.question(t)
	f.questioned()
	f.answered(false)
	if f.replied(t) {
		t.Fatal("Cancel let the shutdown go")
	}
	f.still(t)
	if !f.holds(reasonShutDown) {
		t.Fatal("the next shutdown went without asking")
	}
	f.question(t)
}

// A window that does not hear a log out in time (the Mac is busy then) hands nothing in: the log
// out is called off, which keeps the daemon's text, and the window's late answer does nothing.
// ⌘Q stays the way out of a window that hangs.
func TestHeldQuitIsCalledOffWhenTheWindowDoesNotHear(t *testing.T) {
	f := newFakeQuits(20 * time.Millisecond)
	f.setAsks(true, true)
	f.holds(reasonRestart)
	f.question(t)
	if f.replied(t) {
		t.Fatal("a restart the window did not hear went")
	}
	// The window comes to it late: it asks nothing, and its answer does nothing.
	if f.questioned() {
		t.Fatal("the window may ask about a restart that was called off")
	}
	f.answered(true)
	f.still(t)
}

func TestHeldQuitIsCalledOffWhenTheWindowHeardButStops(t *testing.T) {
	f := newFakeQuitsAnswering(time.Second, 20*time.Millisecond)
	f.setAsks(true, true)
	f.holds(reasonLogOut)
	f.question(t)
	f.heard()
	if f.replied(t) {
		t.Fatal("a log out the window stopped on went")
	}
}

// A log out waits longer than ⌘Q for the window to hear and ask: at the end of a session the
// Mac is busy, and the window's question comes late.
func TestHeldQuitWaitsLongerForTheWindow(t *testing.T) {
	onFakeClock(t, func(t *testing.T) {
		f := newFakeQuits(20 * time.Millisecond)
		f.setAsks(false, true)
		f.holds(reasonShutDown)
		f.question(t)
		// Past ⌘Q's wait to be heard.
		f.still(t)
		f.heard()
		f.questioned()
		f.answered(true)
		if !f.replied(t) {
			t.Fatal("the yes to a question that came late called the shutdown off")
		}
	})
}

// ⌘Q asked, and a log out joined its question; the window hears neither: the log out is called
// off, and ⌘Q with it, as AppKit takes ⌘Q's quit as part of the log out. The next ⌘Q asks again.
func TestHeldQuitThatJoinedAQuitIsCalledOffWhenTheWindowDoesNotHear(t *testing.T) {
	onFakeClock(t, func(t *testing.T) {
		f := newFakeQuits(20 * time.Millisecond)
		f.setAsks(true, true)
		if f.shouldQuit() {
			t.Fatal("⌘Q with the window's own text went at once")
		}
		f.question(t)
		if !f.holds(reasonLogOut) {
			t.Fatal("a log out while ⌘Q asked went at once")
		}
		if f.replied(t) {
			t.Fatal("a log out that joined a question the window did not hear went")
		}
		f.still(t)
		if f.shouldQuit() {
			t.Fatal("⌘Q after the log out was called off went unasked")
		}
		f.question(t)
	})
}

// ⌘Q and "quit all applications" leave the daemon running: a window that does not hear them
// holds neither up, as before.
func TestQuitThatEndsTheAppAloneGoesWhenTheWindowDoesNotHear(t *testing.T) {
	f := newFakeQuits(20 * time.Millisecond)
	f.setAsks(true, true)
	f.holds(reasonQuitAll)
	f.question(t)
	if !f.replied(t) {
		t.Fatal("quit all, which the window did not hear, was called off")
	}
	f.still(t)
	if f.shouldQuit() {
		t.Fatal("⌘Q with the window's own text went at once")
	}
	f.question(t)
	f.quitsAgain(t)
}

// A window whose script died under its question can answer no more: the log out is called off,
// which keeps the text.
func TestHeldQuitIsCalledOffWhenTheWindowStopsAsking(t *testing.T) {
	onFakeClock(t, func(t *testing.T) {
		f := newFakeQuitsAnswering(time.Second, time.Second)
		f.aliveWait = 40 * time.Millisecond
		f.setAsks(false, true)
		f.holds(reasonLogOut)
		f.question(t)
		f.questioned()
		// Twice the wait, with a word every half of it: the question holds.
		for range 4 {
			time.Sleep(20 * time.Millisecond)
			f.stillAsking()
		}
		select {
		case quit := <-f.replies:
			t.Fatalf("a log out whose window still asks had a reply (%v)", quit)
		default:
		}
		if f.replied(t) {
			t.Fatal("a log out whose window stopped asking went")
		}
		f.answered(true)
		f.still(t)
	})
}

// ⌘Q asked first; a log out then joins its question, and the answer is the log out's reply.
func TestHeldQuitJoinsTheQuestionOut(t *testing.T) {
	f := newFakeQuits(time.Second)
	f.setAsks(true, false)
	if f.shouldQuit() {
		t.Fatal("⌘Q with the window's own text went at once")
	}
	if q := f.question(t); q != (quitQuestion{Asks: true}) {
		t.Fatalf("⌘Q's question = %+v", q)
	}
	f.questioned()
	if !f.holds(reasonLogOut) {
		t.Fatal("a log out while ⌘Q asked went at once")
	}
	f.still(t)
	f.answered(true)
	if !f.replied(t) {
		t.Fatal("the yes called the log out off")
	}
	f.still(t)
}

// ⌘Q's question leaves the daemon's text out: on its yes, a log out that joined it asks about
// that too, and the answer to that is the reply.
func TestHeldQuitAsksAboutTheDaemonsTextAfterAQuitsYes(t *testing.T) {
	f := newFakeQuits(time.Second)
	f.setAsks(true, true)
	f.shouldQuit()
	f.question(t)
	f.questioned()
	f.holds(reasonShutDown)
	f.answered(true)
	if q := f.question(t); q != (quitQuestion{Asks: true, Ends: "shutdown"}) {
		t.Fatalf("question after ⌘Q's yes = %+v, want the shutdown's", q)
	}
	f.still(t)
	f.questioned()
	f.answered(false)
	if f.replied(t) {
		t.Fatal("Cancel let the shutdown go")
	}
	f.still(t)
}

// A relaunch hands in first; a log out then joins it, and the relaunch does not start.
func TestHeldQuitDuringARelaunchDoesNotStartIt(t *testing.T) {
	ran := 0
	f := newFakeQuits(time.Second)
	f.setAsks(true, false)
	f.relaunchWith(func() error { ran++; return nil })
	f.question(t)
	f.heard()
	if !f.holds(reasonRestart) {
		t.Fatal("a restart during a relaunch went at once")
	}
	f.answered(true)
	if !f.replied(t) {
		t.Fatal("the yes called the restart off")
	}
	f.still(t)
	if ran != 0 {
		t.Fatalf("relaunch ran %d times during a restart, want 0", ran)
	}
}

// Without the hook (it could not be installed) a log out goes at once, as Wails has it.
func TestHeldQuitNeedsTheHook(t *testing.T) {
	f := newFakeQuits(time.Second)
	f.reply = nil
	f.setAsks(true, true)
	if f.holds(reasonLogOut) {
		t.Fatal("a log out was held with no way to reply")
	}
	f.still(t)
}
