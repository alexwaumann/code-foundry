package main

import (
	"errors"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
)

// A dictation that a double tap locked, through the service.

// pump is the service's loop taking what finished runs say, until cond.
func (r *holdRig) pump(t *testing.T, what string, cond func() bool) {
	t.Helper()
	deadline := time.After(2 * time.Second)
	for !cond() {
		select {
		case run := <-r.s.overs:
			r.s.runOver(run)
		case <-time.After(time.Millisecond):
		case <-deadline:
			t.Fatalf("%s: log %q", what, r.log.all())
		}
	}
}

func (r *holdRig) logged(line string) func() bool {
	return func() bool { return slices.Contains(r.log.all(), line) }
}

// since is what was logged after the first n lines, sorted: tones and calls race on purpose.
func (r *holdRig) since(n int) []string {
	got := r.log.all()[n:]
	slices.Sort(got)
	return got
}

func handsFree(edit func(*v1.DictationSnapshot)) *v1.DictationSnapshot {
	return holdSnapshot(func(s *v1.DictationSnapshot) {
		s.HandsFree = true
		if edit != nil {
			edit(s)
		}
	})
}

// open is the snapshot with a session open.
func open(id, client string, edit func(*v1.DictationSnapshot)) *v1.DictationSnapshot {
	return handsFree(func(s *v1.DictationSnapshot) {
		s.State = v1.DictationState_DICTATION_STATE_LISTENING
		s.Session = &v1.DictationSession{Id: id, ClientId: client}
		if edit != nil {
			edit(s)
		}
	})
}

// doubleTap locks a dictation and returns how much was logged by the time it listens.
func (r *holdRig) doubleTap(t *testing.T, listening string) int {
	t.Helper()
	for _, ev := range []altEvent{flagsAt(0, flagLeftAlt), flagsAt(80, 0), flagsAt(180, flagLeftAlt), flagsAt(260, 0)} {
		r.s.event(ev)
	}
	if r.s.current == nil || !r.s.current.handsFree {
		t.Fatal("a double tap did not lock")
	}
	r.pump(t, "both taps start", func() bool {
		n := 0
		for _, l := range r.log.all() {
			if l == listening {
				n++
			}
		}
		return n == 2
	})
	return len(r.log.all())
}

var (
	endingTap = []altEvent{flagsAt(5000, flagLeftAlt), flagsAt(5080, 0)}
	escape    = []altEvent{keyAt(5000, keyCodeEscape)}
	typing    = []altEvent{keyAt(1000, 14), keyAt(1100, 36), flagsAt(1200, flagLeftAlt), keyAt(1250, 123), flagsAt(1300, 0)}
)

func TestHandsFreeEnds(t *testing.T) {
	target := func(s *v1.DictationSnapshot) { s.ComposerTarget = true }
	field := func(s *v1.DictationSnapshot) { s.FieldTarget = true }
	send := func(evs ...[]altEvent) func(*holdRig) {
		return func(r *holdRig) {
			for _, ev := range slices.Concat(evs...) {
				r.s.event(ev)
			}
		}
	}
	in := func(app frontApp, then func(*holdRig)) func(*holdRig) {
		return func(r *holdRig) {
			r.os.set(func(f *fakeHoldOS) { f.front = app })
			then(r)
		}
	}
	// A real session's id differs for each press; the fake's two are both s1, which a snapshot
	// then names.
	sees := func(snaps ...*v1.DictationSnapshot) func(*holdRig) {
		return func(r *holdRig) {
			for _, s := range snaps {
				r.s.update(holdUpdate{conn: r.conn, snap: s})
			}
		}
	}
	off := handsFree(func(s *v1.DictationSnapshot) { s.Enabled = false })
	lost := func(r *holdRig) { r.s.update(holdUpdate{}) }
	pasted := []string{"paste Said.", "release s1", "tone stop"}
	copied := []string{"copy Said.", "release s1", "tone stop"}

	tests := []struct {
		name  string
		snap  func(*v1.DictationSnapshot)
		front frontApp
		end   func(*holdRig)
		want  []string
	}{
		{"system: a tap lands the text", nil, notesApp, send(endingTap), pasted},
		{"system: typing and shortcuts first", nil, notesApp, send(typing, endingTap), pasted},
		{"system: Escape discards it", nil, notesApp, send(escape), []string{"stop s1"}},
		{"system: the tap goes", nil, notesApp, func(r *holdRig) { r.s.stopTap("a test") }, pasted},
		{"system: macOS ends the tap", nil, notesApp, func(r *holdRig) { r.s.tapEnded() }, pasted},
		{"system: dictation is turned off", nil, notesApp, sees(off), pasted},
		{"system: the daemon goes", nil, notesApp, lost, pasted},
		{"system: into the app in front at the ending tap", nil, notesApp, in(mailApp, send(endingTap)), pasted},
		{"system: into a field of our own", field, notesApp, in(ownApp, send(endingTap)), []string{"paste here Said.", "release s1", "tone stop"}},
		{"system: not into whatever else of ours has the keyboard", nil, notesApp, in(ownApp, send(endingTap)), copied},
		{"system: with anywhere off, not into another app", func(s *v1.DictationSnapshot) { s.FieldTarget, s.Anywhere = true, false }, ownApp, in(mailApp, send(endingTap)), copied},
		{"composer: a tap releases it", target, ownApp, send(typing, endingTap), []string{"hold release", "tone stop"}},
		{"composer: from any app", target, ownApp, in(mailApp, send(endingTap)), []string{"hold release", "tone stop"}},
		{"composer: Escape discards it", target, ownApp, send(escape), []string{"hold discard"}},
		{"composer: the tap goes", target, ownApp, func(r *holdRig) { r.s.stopTap("a test") }, []string{"hold release", "tone stop"}},
		{"composer: the daemon goes", target, ownApp, lost, []string{"hold release", "tone stop"}},
		{"composer: its session ends", target, ownApp, sees(open("w1", "c", target), handsFree(target)), []string{"tone stop"}},
		{"composer: its session is on its way out, a prompt sent", target, ownApp, sees(open("w1", "c", target), open("w1", "c", func(s *v1.DictationSnapshot) { s.Session.Stopping = true })), []string{"tone stop"}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			r := newHoldRig(t)
			r.os.set(func(f *fakeHoldOS) { f.front = tt.front })
			r.conn.flushed = []string{"Said."}
			r.s.update(holdUpdate{conn: r.conn, snap: handsFree(tt.snap)})
			listening := "start system"
			if tt.front == ownApp && !handsFree(tt.snap).GetFieldTarget() {
				listening = "hold press"
			}
			n := r.doubleTap(t, listening)
			tap := r.s.current.tap.(*fakeTap)
			run := r.s.current
			tt.end(r)
			if r.s.current != nil {
				t.Fatal("it goes on")
			}
			<-run.done
			r.land()
			if got := r.since(n); !reflect.DeepEqual(got, tt.want) {
				t.Errorf("got  %q\nwant %q", got, tt.want)
			}
			if asked := tap.asked(); asked[len(asked)-1] != "leave" {
				t.Errorf("the Escape was not given back: %q", asked)
			}
		})
	}
}

// A session that ends by itself lands at once, with nothing touched, and the next press starts
// another.
func TestHandsFreeSessionEndsItself(t *testing.T) {
	r := newHoldRig(t)
	r.conn.phrases = []string{"Heard."}
	r.s.update(holdUpdate{conn: r.conn, snap: handsFree(nil)})
	n := r.doubleTap(t, "start system")
	run := r.s.current
	// The first tap's stream may be the one there still, until the second opens its own.
	r.pump(t, "the machine lets go", func() bool {
		r.conn.end(nil)
		return r.s.current == nil
	})
	<-run.done
	r.land()
	if got, want := r.since(n), []string{"paste Heard.", "tone stop"}; !reflect.DeepEqual(got, want) {
		t.Errorf("got %q, want %q", got, want)
	}
	r.s.event(flagsAt(9000, flagLeftAlt))
	if r.s.current == nil || r.s.current == run {
		t.Error("the next press did not start another")
	}
}

// What never got a session holds on to nothing: not the keys, not the audio, not the Escape.
func TestHoldLetsGoOfWhatDidNotStart(t *testing.T) {
	for _, tt := range []struct {
		name string
		edit func(*holdRig)
		snap func(*v1.DictationSnapshot)
		took bool
	}{
		{name: "Start fails", edit: func(r *holdRig) { r.conn.startErr = []error{errors.New("a"), errors.New("b")} }, took: true},
		{name: "nowhere to go", snap: func(s *v1.DictationSnapshot) { s.Anywhere = false }},
	} {
		t.Run(tt.name, func(t *testing.T) {
			r := newHoldRig(t)
			if tt.edit != nil {
				tt.edit(r)
			}
			r.s.update(holdUpdate{conn: r.conn, snap: handsFree(tt.snap)})
			for _, ev := range []altEvent{flagsAt(0, flagLeftAlt), flagsAt(80, 0), flagsAt(180, flagLeftAlt), flagsAt(260, 0)} {
				r.s.event(ev)
			}
			tap := r.s.last.tap.(*fakeTap)
			r.pump(t, "the machine lets go", func() bool { return r.s.current == nil })
			if r.s.hold.phase != phaseIdle {
				t.Errorf("phase %d", r.s.hold.phase)
			}
			asked := tap.asked()
			if took := strings.Contains(strings.Join(asked, " "), "take"); took != tt.took && !tt.took {
				t.Errorf("took the Escape with nowhere to go: %q", asked)
			}
			if asked[len(asked)-1] != "leave" {
				t.Errorf("the Escape was not given back: %q", asked)
			}
		})
	}
}

// The Escape is the hold's from 300 ms after the press, on the tap's own clock, and until it
// ends.
func TestHoldTakesTheEscape(t *testing.T) {
	r := newHoldRig(t)
	r.s.update(holdUpdate{conn: r.conn, snap: holdSnapshot(nil)})
	r.s.event(flagsAt(7000, flagLeftAlt))
	tap := r.s.current.tap.(*fakeTap)
	r.pump(t, "it is taken", func() bool { return len(tap.asked()) > 0 })
	r.s.event(flagsAt(7500, 0))
	r.wait(t)
	if got, want := tap.asked(), []string{"take 7.3s", "leave"}; !reflect.DeepEqual(got, want) {
		t.Errorf("got %q, want %q", got, want)
	}
}

// Hands-free, an Escape cancels at any time, so from the lock on the app in front must not get one
// either: here it comes 150 ms after the second press.
func TestHandsFreeTakesTheEscapeAtOnce(t *testing.T) {
	const lead = 7000
	taps := []altEvent{flagsAt(lead, flagLeftAlt), flagsAt(lead+60, 0), flagsAt(lead+150, flagLeftAlt), flagsAt(lead+210, 0)}
	took := func(tap *fakeTap, line string) func() bool {
		return func() bool { return slices.Contains(tap.asked(), line) }
	}
	for _, tt := range []struct {
		name string
		do   func(*testing.T, *holdRig, *fakeTap)
	}{
		{"the lock comes last", func(t *testing.T, r *holdRig, tap *fakeTap) {
			for _, ev := range taps[:3] {
				r.s.event(ev)
			}
			r.pump(t, "the second press takes it as a hold does", took(tap, "take 7.45s"))
			r.s.event(taps[3])
		}},
		{"where it goes is known last", func(_ *testing.T, r *holdRig, _ *fakeTap) {
			block := make(chan struct{})
			r.os.set(func(f *fakeHoldOS) { f.blockIn = block })
			for _, ev := range taps {
				r.s.event(ev)
			}
			close(block)
		}},
		{"our menu closes last", func(t *testing.T, r *holdRig, tap *fakeTap) {
			for _, ev := range taps[:3] {
				r.s.event(ev)
			}
			r.s.menuOpen(true, (lead+160)*time.Millisecond)
			r.s.event(taps[3])
			r.waitTimer(t)
			if asked := tap.asked(); asked[len(asked)-1] != "leave" {
				t.Errorf("the open menu lost its Escape: %q", asked)
			}
			r.s.menuOpen(false, (lead+220)*time.Millisecond)
		}},
	} {
		t.Run(tt.name, func(t *testing.T) {
			r := newHoldRig(t)
			r.s.update(holdUpdate{conn: r.conn, snap: handsFree(nil)})
			tap := r.s.tap.(*fakeTap)
			tt.do(t, r, tap)
			r.pump(t, "it is taken at once", took(tap, "take 7.15s"))
			r.s.event(keyAt(lead+300, keyCodeEscape))
			if r.s.current != nil {
				t.Error("the Escape did not cancel it")
			}
			if asked := tap.asked(); !reflect.DeepEqual(asked[len(asked)-2:], []string{"take 7.15s", "leave"}) {
				t.Errorf("asked %q", asked)
			}
			r.wait(t)
		})
	}
}

// A run that looks where to go only after the hold is over must not take the Escape then.
func TestHoldOverTakesNoEscape(t *testing.T) {
	r := newHoldRig(t)
	block := make(chan struct{})
	r.os.set(func(f *fakeHoldOS) { f.blockIn = block })
	r.s.update(holdUpdate{conn: r.conn, snap: holdSnapshot(nil)})
	r.s.event(flagsAt(0, flagLeftAlt))
	tap := r.s.current.tap.(*fakeTap)
	r.s.event(flagsAt(100, 0))
	close(block)
	r.wait(t)
	if got, want := tap.asked(), []string{"leave"}; !reflect.DeepEqual(got, want) {
		t.Errorf("got %q, want %q", got, want)
	}
}

// Typing while it runs moves the caret, so what lands does not join the dictation before.
func TestHandsFreeTypingEndsTheContinuation(t *testing.T) {
	for _, tt := range []struct {
		name   string
		during []altEvent
		want   string
	}{
		{"nothing typed: it joins", nil, "paste  and two."},
		{"something typed: it does not", []altEvent{keyAt(1000, 14)}, "paste And two."},
	} {
		t.Run(tt.name, func(t *testing.T) {
			r := newHoldRig(t)
			r.conn.flushed = []string{"And two."}
			r.s.land(pasteJob{text: "One,", pressed: notesApp})
			r.s.update(holdUpdate{conn: r.conn, snap: handsFree(nil)})
			r.doubleTap(t, "start system")
			for _, ev := range slices.Concat(tt.during, endingTap) {
				r.s.event(ev)
			}
			r.wait(t)
			r.land()
			if got := r.log.all(); !slices.Contains(got, tt.want) {
				t.Errorf("got %q, want %q in it", got, tt.want)
			}
		})
	}
}

// Other audio stays lowered while a hands-free dictation runs, and comes back when its session
// ends by itself.
func TestHandsFreeLowersAudio(t *testing.T) {
	r := newHoldRig(t)
	r.os.set(func(f *fakeHoldOS) { f.front = ownApp })
	composer := func(s *v1.DictationSnapshot) { s.OtherAudio, s.ComposerTarget = "lower", true }
	r.s.update(holdUpdate{conn: r.conn, snap: handsFree(composer)})
	r.doubleTap(t, "hold press")
	r.pump(t, "the first tap's audio is let go", r.logged("audio released"))
	r.s.update(holdUpdate{conn: r.conn, snap: open("w1", "c", composer)})
	select {
	case <-r.s.current.decided:
		t.Fatal("let go while it runs")
	default:
	}
	run := r.s.current
	r.s.update(holdUpdate{conn: r.conn, snap: handsFree(composer)})
	select {
	case <-run.decided:
	default:
		t.Fatal("still lowered")
	}
}

func TestWindowSession(t *testing.T) {
	t0 := time.Unix(1000, 0)
	ready := handsFree(nil)
	loading := handsFree(func(s *v1.DictationSnapshot) { s.State = v1.DictationState_DICTATION_STATE_LOADING })
	stopping := func(id string) *v1.DictationSnapshot {
		return open(id, "c", func(s *v1.DictationSnapshot) { s.Session.Stopping = true })
	}
	is := func(id string) *v1.DictationSnapshot { return open(id, "c", nil) }
	type look struct {
		at   time.Duration
		snap *v1.DictationSnapshot
	}
	tests := []struct {
		name  string
		other string
		looks []look
		ended bool // on the last look; never before
	}{
		{"open", "", []look{{0, ready}, {time.Second, is("a")}, {time.Hour, is("a")}}, false},
		{"gone", "", []look{{0, is("a")}, {time.Second, ready}}, true},
		{"stopping", "", []look{{0, is("a")}, {time.Second, stopping("a")}}, true},
		{"another took its place", "", []look{{0, is("a")}, {time.Second, is("b")}}, true},
		{"the one before it still shows", "x", []look{{0, is("x")}, {time.Second, stopping("x")}, {2 * time.Second, ready}, {2500 * time.Millisecond, is("a")}, {time.Hour, is("a")}}, false},
		{"the window kept the one it had", "x", []look{{0, is("x")}, {windowStartWait, is("x")}, {time.Hour, is("x")}}, false},
		{"and that one ends", "x", []look{{0, is("x")}, {windowStartWait, is("x")}, {time.Hour, ready}}, true},
		{"none in time", "", []look{{0, ready}, {windowStartWait - 1, ready}, {windowStartWait, ready}}, true},
		{"a model takes its time", "", []look{{0, loading}, {time.Minute, loading}, {time.Minute + time.Second, ready}, {time.Minute + 2*time.Second, is("a")}}, false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			w := windowSession{since: t0, other: tt.other}
			for i, l := range tt.looks {
				want := tt.ended && i == len(tt.looks)-1
				if got := w.ended(t0.Add(l.at), l.snap); got != want {
					t.Errorf("look %d: ended = %t", i, got)
				}
			}
		})
	}
}
