package main

import (
	"reflect"
	"slices"
	"testing"
	"time"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
)

// What the menu bar item asks of the hold key (docs/notes/dictation-menu-bar.md).

// startFromMenu runs the menu's Start dictation until it listens, and returns how much was logged.
func (r *holdRig) startFromMenu(t *testing.T, listening string) int {
	t.Helper()
	r.s.startHandsFree(4 * time.Second)
	if r.s.current == nil || !r.s.current.handsFree {
		t.Fatal("the menu did not start a hands-free dictation")
	}
	r.pump(t, "it listens", r.logged(listening))
	return len(r.log.all())
}

func TestMenuStartsAndStops(t *testing.T) {
	composer := func(s *v1.DictationSnapshot) { s.ComposerTarget = true }
	stop := func(r *holdRig) { r.s.stopHandsFree(9 * time.Second) }
	in := func(app frontApp, then func(*holdRig)) func(*holdRig) {
		return func(r *holdRig) { r.os.set(func(f *fakeHoldOS) { f.front = app }); then(r) }
	}
	silence := func(r *holdRig) {
		// The stream opens after the session starts.
		r.pump(t, "it ends", func() bool { r.conn.end(nil); return r.s.current == nil })
	}
	pasted := []string{"paste Said.", "release s1", "tone stop"}
	copied := []string{"copy Said.", "release s1", "tone stop"}
	tests := []struct {
		name  string
		snap  func(*v1.DictationSnapshot)
		os    func(*fakeHoldOS)
		front frontApp
		// phrases are heard before the end, flushed at it.
		phrases, flushed []string
		listening        string
		end              func(*holdRig)
		want             []string
		kept             bool
	}{
		{name: "into the app in front", front: notesApp, end: stop, want: pasted, kept: true},
		{name: "into the app in front at the end", front: notesApp, end: in(mailApp, stop), want: pasted, kept: true},
		{name: "with the double tap off", snap: func(s *v1.DictationSnapshot) { s.HandsFree = false }, front: notesApp, end: stop, want: pasted, kept: true},
		{name: "a tap of the key ends it too", front: notesApp, end: func(r *holdRig) {
			for _, ev := range endingTap {
				r.s.event(ev)
			}
		}, want: pasted, kept: true},
		{name: "Escape discards it", front: notesApp, end: func(r *holdRig) { r.s.event(escape[0]) }, want: []string{"stop s1"}},
		{name: "a password field", os: func(f *fakeHoldOS) { f.password = true }, front: notesApp, end: stop, want: copied},
		{name: "macOS does not trust the app", os: func(f *fakeHoldOS) { f.trust = false }, front: notesApp, end: stop, want: copied, kept: true},
		{name: "in the window's composer", snap: composer, front: ownApp, listening: "hold press", end: stop, want: []string{"hold release", "tone stop"}},
		{name: "in the window with nothing that takes text", front: ownApp, end: stop, want: copied, kept: true},
		{name: "in the window with nothing, then another app", front: ownApp, end: in(notesApp, stop), want: pasted, kept: true},
		{name: "in the window with nothing, and silence ends it", front: ownApp, phrases: []string{"Said."}, end: silence, want: []string{"copy Said.", "tone stop"}, kept: true},
		{name: "dictation is turned off", front: notesApp, end: func(r *holdRig) {
			r.s.update(holdUpdate{conn: r.conn, snap: handsFree(func(s *v1.DictationSnapshot) { s.Enabled = false })})
		}, want: pasted, kept: true},
		{name: "dictation is turned off, with no tap", os: func(f *fakeHoldOS) { f.trust = false }, front: notesApp, end: func(r *holdRig) {
			r.s.update(holdUpdate{conn: r.conn, snap: handsFree(func(s *v1.DictationSnapshot) { s.Enabled = false })})
		}, want: copied, kept: true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			r := newHoldRig(t)
			r.s.recent.setOn(true)
			r.os.set(func(f *fakeHoldOS) {
				f.front = tt.front
				if tt.os != nil {
					tt.os(f)
				}
			})
			r.conn.phrases, r.conn.flushed = tt.phrases, tt.flushed
			if tt.phrases == nil {
				r.conn.flushed = []string{"Said."}
			}
			r.s.update(holdUpdate{conn: r.conn, snap: handsFree(tt.snap)})
			listening := tt.listening
			if listening == "" {
				listening = "start system"
			}
			n := r.startFromMenu(t, listening)
			run := r.s.current
			r.s.publish()
			if !r.s.status().Running {
				t.Error("the menu does not say that it runs")
			}
			r.s.startHandsFree(5 * time.Second)
			if r.s.current != run {
				t.Error("a second start began another")
			}
			tt.end(r)
			if r.s.current != nil {
				t.Fatal("it goes on")
			}
			<-run.done
			r.land()
			r.s.publish()
			if r.s.status().Running {
				t.Error("the menu still says that it runs")
			}
			if got := r.since(n); !reflect.DeepEqual(got, tt.want) {
				t.Errorf("got  %q\nwant %q", got, tt.want)
			}
			if _, kept := r.s.recent.newest(); kept != tt.kept {
				t.Errorf("kept with the recent ones: %t, want %t", kept, tt.kept)
			}
		})
	}
}

// Stop ends a session that is not the hold key's: a composer's, begun with its button, or a
// script's. Never one of the host's own, nor one that is ending.
func TestMenuStopsAnotherSession(t *testing.T) {
	for _, tt := range []struct {
		name, client string
		stopping     bool
		want         bool
	}{
		{"a composer's", "c-1", false, true},
		{"a script's", cliClientID, false, true},
		{"one that is ending", "c-1", true, false},
		{"a hold's, still flushing", overlayClientID, false, false},
	} {
		t.Run(tt.name, func(t *testing.T) {
			r := newHoldRig(t)
			r.s.update(holdUpdate{conn: r.conn, snap: open("w1", tt.client, func(s *v1.DictationSnapshot) { s.Session.Stopping = tt.stopping })})
			r.s.publish()
			if got := r.s.status().Running; got != tt.want {
				t.Errorf("running %t, want %t", got, tt.want)
			}
			if !tt.want {
				return
			}
			r.s.stopHandsFree(time.Second)
			r.pump(t, "it is finished", r.logged("finish w1"))
			r.s.startHandsFree(2 * time.Second)
			if r.s.current != nil {
				t.Error("a start while the session is open")
			}
		})
	}
}

// Each dictation from the menu comes after a click, which no tap may have heard: it never joins the
// one before as if nothing had happened.
func TestMenuStartEndsTheContinuation(t *testing.T) {
	r := newHoldRig(t)
	r.os.set(func(f *fakeHoldOS) { f.front = ownApp })
	r.conn.flushed = []string{"And two."}
	r.s.update(holdUpdate{conn: r.conn, snap: handsFree(func(s *v1.DictationSnapshot) { s.FieldTarget = true })})
	r.s.land(pasteJob{text: "One,", pressed: ownApp})
	r.startFromMenu(t, "start system")
	r.s.stopHandsFree(9 * time.Second)
	r.wait(t)
	r.land()
	if got := r.log.all(); !slices.Contains(got, "paste here And two.") {
		t.Errorf("log %q", got)
	}
}

func TestHoldKeyPause(t *testing.T) {
	r := newHoldRig(t)
	now := time.Unix(1000, 0)
	taps := func() int {
		r.os.mu.Lock()
		defer r.os.mu.Unlock()
		return len(r.os.taps)
	}
	paused := func(want bool) func(*v1.DictationAccessibility) bool {
		return func(a *v1.DictationAccessibility) bool {
			return a.GetPaused() == want && a.GetGranted() && !a.GetTapSilent()
		}
	}
	r.conn.flushed = []string{"Said."}
	r.s.update(holdUpdate{conn: r.conn, snap: handsFree(nil)})
	r.doubleTap(t, "start system")
	run := r.s.current

	// What runs lands, the tap goes, and the daemon is told.
	r.s.pause(true, now)
	if r.s.tap != nil || r.s.current != nil {
		t.Fatal("paused, and still listening")
	}
	<-run.done
	r.land()
	if got := r.log.all(); !slices.Contains(got, "paste Said.") {
		t.Errorf("the dictation did not land: %q", got)
	}
	r.conn.lastReport(t, paused(true))
	if r.s.period() != holdTrustRecheck {
		t.Errorf("period %s", r.s.period())
	}

	// No check and no snapshot brings the tap back, nor calls it silent.
	r.s.snap = handsFree(func(s *v1.DictationSnapshot) { s.Accessibility.Paused = true })
	for range tapSilentChecks + 1 {
		now = now.Add(holdTrustRecheck)
		r.os.set(func(f *fakeHoldOS) { f.age = 0 })
		r.s.check(now)
	}
	if taps() != 1 || r.s.sent != nil {
		t.Fatalf("%d taps while paused, sent %v", taps(), r.s.sent)
	}

	// The menu still starts one.
	r.startFromMenu(t, "start system")
	run = r.s.current
	r.s.stopHandsFree(time.Second)
	<-run.done
	r.land()

	r.s.pause(false, now)
	if taps() != 2 || r.s.tap == nil {
		t.Fatalf("%d taps after resuming", taps())
	}
	r.conn.lastReport(t, paused(false))

	// Turned off and on again, dictation has its key back.
	r.s.pause(true, now)
	r.s.update(holdUpdate{conn: r.conn, snap: handsFree(func(s *v1.DictationSnapshot) { s.Enabled = false })})
	r.s.pause(true, now) // nothing to pause
	r.s.update(holdUpdate{conn: r.conn, snap: handsFree(nil)})
	if r.s.paused || r.s.tap == nil {
		t.Error("still paused after dictation was turned off and on")
	}
}

// An Escape that closes the menu is not the dictation's.
func TestMenuKeepsItsEscape(t *testing.T) {
	at := func(ms int) time.Duration { return time.Duration(ms) * time.Millisecond }
	for _, tt := range []struct {
		name string
		do   func(*holdRig)
		over bool
		tap  []string
	}{
		{"while it is open", func(r *holdRig) {
			r.s.menuOpen(true, at(5000))
			r.s.event(keyAt(5100, keyCodeEscape))
		}, false, []string{"take 4.3s", "leave"}},
		{"heard after it closed", func(r *holdRig) {
			r.s.menuOpen(true, at(5000))
			r.s.menuOpen(false, at(5110))
			r.s.event(keyAt(5100, keyCodeEscape))
		}, false, []string{"take 4.3s", "leave", "take 4.3s"}},
		{"one from before it opened", func(r *holdRig) {
			r.s.menuOpen(true, at(5000))
			r.s.event(keyAt(4990, keyCodeEscape))
		}, true, []string{"take 4.3s", "leave", "leave"}},
		{"the next one", func(r *holdRig) {
			r.s.menuOpen(true, at(5000))
			r.s.menuOpen(false, at(5110))
			r.s.event(keyAt(6000, keyCodeEscape))
		}, true, []string{"take 4.3s", "leave", "take 4.3s", "leave"}},
	} {
		t.Run(tt.name, func(t *testing.T) {
			r := newHoldRig(t)
			r.s.update(holdUpdate{conn: r.conn, snap: handsFree(nil)})
			r.startFromMenu(t, "start system")
			tap := r.s.current.tap.(*fakeTap)
			tt.do(r)
			if over := r.s.current == nil; over != tt.over {
				t.Errorf("over %t, want %t", over, tt.over)
			}
			if got := tap.asked(); !reflect.DeepEqual(got, tt.tap) {
				t.Errorf("asked %q, want %q", got, tt.tap)
			}
		})
	}
}

func TestAltHoldStartStop(t *testing.T) {
	h := altHold{}
	if got := h.stop(0); got != nil {
		t.Errorf("stop with nothing running: %v", got)
	}
	if got := h.start(time.Second); !reflect.DeepEqual(got, []altReport{{Kind: altReportStarted, Asked: true}, {Kind: altReportLocked}}) {
		t.Errorf("start: %v", got)
	}
	if got := h.start(2 * time.Second); got != nil {
		t.Errorf("a second start: %v", got)
	}
	if got := h.stop(3 * time.Second); !reflect.DeepEqual(got, []altReport{{Kind: altReportCounted, Held: 2 * time.Second}}) {
		t.Errorf("stop: %v", got)
	}
	// While the key is held, the hold is what runs.
	h.Step(flagsAt(4000, flagLeftAlt))
	if got := h.start(4100 * time.Millisecond); got != nil {
		t.Errorf("start during a hold: %v", got)
	}
	if got := h.stop(4200 * time.Millisecond); got != nil {
		t.Errorf("stop during a hold: %v", got)
	}
}
