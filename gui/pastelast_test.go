package main

import (
	"errors"
	"fmt"
	"log/slog"
	"reflect"
	"testing"
	"time"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
)

// fakeHotKeys, fakeChordHold and fakeRecentPicker log what is asked of them.
type fakeHotKeys struct {
	log *holdLog
	err error
}

func (f *fakeHotKeys) listen(func(bool, time.Duration)) {}
func (f *fakeHotKeys) set(h hotKey) error {
	f.log.add(fmt.Sprintf("set %d %#x", h.Key, h.Modifiers))
	return f.err
}
func (f *fakeHotKeys) clear() { f.log.add("clear") }

type fakeChordHold struct {
	log  *holdLog
	busy bool
}

func (f *fakeChordHold) takeChord(time.Duration) bool { return !f.busy }
func (f *fakeChordHold) pasteAgain(text string, into frontApp) {
	f.log.add("paste " + text + " into " + into.Name)
}

type fakeRecentPicker struct {
	log    *holdLog
	opened bool
}

func (f *fakeRecentPicker) open() { f.log.add("open"); f.opened = true }
func (f *fakeRecentPicker) close() bool {
	was := f.opened
	f.opened = false
	if was {
		f.log.add("close")
	}
	return was
}

type pasteLastRig struct {
	*pasteLastService
	log    *holdLog
	hold   *fakeChordHold
	picker *fakeRecentPicker
	keys   *fakeHotKeys
	front  frontApp
	takes  bool // our own window takes a paste
}

func newPasteLastRig(edit func(*v1.DictationSnapshot)) *pasteLastRig {
	log := &holdLog{}
	r := &pasteLastRig{log: log, hold: &fakeChordHold{log: log}, picker: &fakeRecentPicker{log: log}, keys: &fakeHotKeys{log: log}, front: notesApp, takes: true}
	r.pasteLastService = &pasteLastService{
		log: slog.New(slog.DiscardHandler), recent: &recentDictations{}, hold: r.hold, picker: r.picker, keys: r.keys, selfPID: holdTestPID,
		frontmost:   func() frontApp { return r.front },
		windowTakes: func() bool { log.add("ask the window"); return r.takes },
	}
	r.init()
	r.recent.setOn(true)
	r.snap.Store(holdSnapshot(func(s *v1.DictationSnapshot) {
		s.PasteLastChord = "alt+shift+v"
		if edit != nil {
			edit(s)
		}
	}))
	return r
}

func TestPasteLastHotKey(t *testing.T) {
	r := newPasteLastRig(nil)
	is := func(what string, want ...string) {
		t.Helper()
		r.follow()
		if got := r.log.all(); !reflect.DeepEqual(got, want) {
			t.Fatalf("%s: %q, want %q", what, got, want)
		}
		r.log.lines = nil
	}
	change := func(edit func(*v1.DictationSnapshot)) {
		r.observe(nil, holdSnapshot(func(s *v1.DictationSnapshot) { s.PasteLastChord = "alt+shift+v"; edit(s) }))
	}
	const v = "set 9 0xa00"
	is("on", v)
	is("nothing changed")
	change(func(s *v1.DictationSnapshot) { s.PasteLastChord = "cmd+alt+p" })
	is("another chord", "set 35 0x900")
	change(func(s *v1.DictationSnapshot) { s.PasteLastChord = "" })
	is("none", "clear")
	change(func(s *v1.DictationSnapshot) { s.Anywhere = false })
	is("anywhere is off, another app in front")
	r.active.Store(true)
	is("our app comes to the front", v)
	r.active.Store(false)
	is("and goes", "clear")
	change(func(*v1.DictationSnapshot) {})
	is("on again", v)
	change(func(s *v1.DictationSnapshot) { s.Enabled = false })
	is("dictation is off", "clear")
	r.keys.err = errors.New("taken")
	change(func(*v1.DictationSnapshot) {})
	is("refused", v)
	is("not tried again by itself")
	change(func(s *v1.DictationSnapshot) { s.PasteLastChord = "cmd+alt+p" })
	is("until it changes", "set 35 0x900")
}

// A chord another app had is tried again once the user turns it, or dictation, off and on, and
// not for anything less: each try that fails is a line in the log.
func TestPasteLastRefusedChord(t *testing.T) {
	const v = "set 9 0xa00"
	set := func(edit func(*v1.DictationSnapshot)) func(*pasteLastRig) {
		return func(r *pasteLastRig) {
			r.observe(nil, holdSnapshot(func(s *v1.DictationSnapshot) {
				s.PasteLastChord = "alt+shift+v"
				if edit != nil {
					edit(s)
				}
			}))
		}
	}
	same := set(nil)
	none := set(func(s *v1.DictationSnapshot) { s.PasteLastChord = "" })
	off := set(func(s *v1.DictationSnapshot) { s.Enabled = false })
	hereOnly := set(func(s *v1.DictationSnapshot) { s.Anywhere = false })
	front := func(on bool) func(*pasteLastRig) { return func(r *pasteLastRig) { r.setActive(on) } }
	follow := func(r *pasteLastRig) { r.follow() }
	for _, tt := range []struct {
		name  string
		steps []func(*pasteLastRig)
		again bool
	}{
		{"cleared and set", []func(*pasteLastRig){none, follow, same, follow}, true},
		{"cleared and set before it looked", []func(*pasteLastRig){none, same, follow}, true},
		{"dictation off and on", []func(*pasteLastRig){off, follow, same, follow}, true},
		{"the same snapshot", []func(*pasteLastRig){same, follow, same, follow}, false},
		{"our app comes and goes", []func(*pasteLastRig){front(true), follow, front(false), follow}, false},
		{"and with anywhere off", []func(*pasteLastRig){hereOnly, follow, front(true), follow, front(false), follow, front(true), follow}, false},
	} {
		t.Run(tt.name, func(t *testing.T) {
			r := newPasteLastRig(nil)
			r.keys.err = errors.New("taken")
			r.follow()
			r.keys.err = nil
			for _, step := range tt.steps {
				step(r)
			}
			want := []string{v}
			if tt.again {
				want = append(want, v)
			}
			if got := r.log.all(); !reflect.DeepEqual(got, want) {
				t.Errorf("%q, want %q", got, want)
			}
		})
	}
}

func TestPasteLast(t *testing.T) {
	inOwn := func(edit func(*v1.DictationSnapshot)) func() *pasteLastRig {
		return func() *pasteLastRig {
			r := newPasteLastRig(edit)
			r.front = ownApp
			return r
		}
	}
	tests := []struct {
		name string
		rig  func() *pasteLastRig
		none bool // nothing kept
		want []string
	}{
		{"into the app in front", func() *pasteLastRig { return newPasteLastRig(nil) }, false, []string{"paste Newest. into Notes"}},
		{"nothing kept", func() *pasteLastRig { return newPasteLastRig(nil) }, true, []string{"open"}},
		{"with no model or microphone all the same", func() *pasteLastRig {
			return newPasteLastRig(func(s *v1.DictationSnapshot) { s.MicDenied = true; s.Model.Downloaded = false })
		}, false, []string{"paste Newest. into Notes"}},
		{"anywhere is off, in another app", func() *pasteLastRig {
			return newPasteLastRig(func(s *v1.DictationSnapshot) { s.Anywhere = false })
		}, false, nil},
		{"dictation is off", func() *pasteLastRig { return newPasteLastRig(func(s *v1.DictationSnapshot) { s.Enabled = false }) }, false, nil},
		{"into our own window", inOwn(nil), false, []string{"ask the window", "paste Newest. into Code Foundry"}},
		{"into our own window, anywhere off", inOwn(func(s *v1.DictationSnapshot) { s.Anywhere = false }), false, []string{"ask the window", "paste Newest. into Code Foundry"}},
		{"where nothing of ours takes text", func() *pasteLastRig { r := inOwn(nil)(); r.takes = false; return r }, false, []string{"ask the window", "paste Newest. into "}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			r := tt.rig()
			if !tt.none {
				r.recent.add(recentDictation{Text: "Older."})
				r.recent.add(recentDictation{Text: "Newest."})
			}
			r.pasteLast()
			if got := r.log.all(); !reflect.DeepEqual(got, tt.want) {
				t.Errorf("got %q, want %q", got, tt.want)
			}
		})
	}
}

func TestPasteLastGesture(t *testing.T) {
	const ms = time.Millisecond
	down, up := pasteLastEvent{true, 0}, pasteLastEvent{false, 80 * ms}
	tests := []struct {
		name string
		edit func(*pasteLastRig)
		do   func(*pasteLastRig)
		want []string
	}{
		{"tapped", nil, func(r *pasteLastRig) { r.event(down); r.event(up) }, []string{"paste Newest. into Notes"}},
		{"held", nil, func(r *pasteLastRig) { r.event(down); r.act(r.press.due(0)); r.event(pasteLastEvent{false, 900 * ms}) }, []string{"open"}},
		{"during a dictation", func(r *pasteLastRig) { r.hold.busy = true }, func(r *pasteLastRig) { r.event(down); r.event(up) }, nil},
		{"with the picker open it closes it", func(r *pasteLastRig) { r.picker.opened = true }, func(r *pasteLastRig) { r.event(down); r.event(up) }, []string{"close"}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			r := newPasteLastRig(nil)
			r.after = func(d time.Duration, _ func()) {
				if d != chordHoldMin {
					t.Errorf("a timer of %s", d)
				}
			}
			r.recent.add(recentDictation{Text: "Newest."})
			if tt.edit != nil {
				tt.edit(r)
			}
			tt.do(r)
			for deadline := time.Now().Add(2 * time.Second); len(r.log.all()) < len(tt.want) && time.Now().Before(deadline); {
				time.Sleep(time.Millisecond)
			}
			if got := r.log.all(); !reflect.DeepEqual(got, tt.want) {
				t.Errorf("got %q, want %q", got, tt.want)
			}
		})
	}
}

// The chord against the hold key: its Option starts a hold, which it cancels, and it does nothing
// while a dictation runs.
func TestHoldTakesTheChord(t *testing.T) {
	now := time.Now()
	at := func(ms int) time.Duration { return time.Duration(ms) * time.Millisecond }
	listening := func(id, client string, edit func(*v1.DictationSession)) func(*v1.DictationSnapshot) {
		return func(s *v1.DictationSnapshot) {
			s.State = v1.DictationState_DICTATION_STATE_LISTENING
			s.Session = &v1.DictationSession{Id: id, ClientId: client}
			if edit != nil {
				edit(s.Session)
			}
		}
	}
	tests := []struct {
		name string
		do   func(*holdRig) bool
		want bool
		log  []string // what the user could notice, or the daemon was told
	}{
		{"nothing runs", func(r *holdRig) bool { return r.s.chord(at(100), now) }, true, nil},
		{"early in its own hold", func(r *holdRig) bool {
			r.s.event(flagsAt(0, flagLeftAlt))
			return r.s.chord(at(150), time.Now())
		}, true, []string{"start system", "stop s1"}},
		{"after Shift cancelled its hold", func(r *holdRig) bool {
			r.s.event(flagsAt(0, flagLeftAlt))
			r.s.event(flagsAt(60, flagLeftAlt|flagShift))
			return r.s.chord(at(150), time.Now())
		}, true, []string{"start system", "stop s1"}},
		{"in a hold that has gone on", func(r *holdRig) bool {
			r.s.event(flagsAt(0, flagLeftAlt))
			return r.s.chord(at(1500), time.Now())
		}, false, []string{"start system"}},
		{"in a dictation the mic started", func(r *holdRig) bool {
			r.s.update(holdUpdate{conn: r.conn, snap: holdSnapshot(listening("c1", "composer", nil))})
			return r.s.chord(at(100), now)
		}, false, nil},
		{"in a script's", func(r *holdRig) bool {
			r.s.update(holdUpdate{conn: r.conn, snap: holdSnapshot(listening("c1", cliClientID, nil))})
			return r.s.chord(at(100), now)
		}, false, nil},
		{"in one that is ending", func(r *holdRig) bool {
			r.s.update(holdUpdate{conn: r.conn, snap: holdSnapshot(listening("c1", "composer", func(s *v1.DictationSession) { s.Stopping = true }))})
			return r.s.chord(at(100), now)
		}, true, nil},
		{"the window's session of the hold it cancelled is still open", func(r *holdRig) bool {
			r.s.dropped, r.s.droppedAt = &holdRun{}, now
			r.s.update(holdUpdate{conn: r.conn, snap: holdSnapshot(listening("c1", "composer", nil))})
			return r.s.chord(at(100), now.Add(50*time.Millisecond))
		}, true, nil},
		{"but not one from before that hold", func(r *holdRig) bool {
			r.s.dropped, r.s.droppedAt = &holdRun{other: "c1"}, now
			r.s.update(holdUpdate{conn: r.conn, snap: holdSnapshot(listening("c1", "composer", nil))})
			return r.s.chord(at(100), now.Add(50*time.Millisecond))
		}, false, nil},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			r := newHoldRig(t)
			r.s.update(holdUpdate{conn: r.conn, snap: holdSnapshot(nil)})
			if got := tt.do(r); got != tt.want {
				t.Errorf("free = %t", got)
			}
			if r.s.last != nil {
				if r.s.current == nil {
					r.wait(t)
				} else {
					r.waitTimer(t)
				}
				r.fireTones()
			}
			var got []string
			for _, l := range r.log.all() {
				if l != "tone start" || r.s.current == nil {
					got = append(got, l)
				}
			}
			for deadline := time.Now().Add(time.Second); len(got) < len(tt.log) && time.Now().Before(deadline); {
				time.Sleep(time.Millisecond)
				got = r.log.all()
			}
			if !reflect.DeepEqual(got, tt.log) {
				t.Errorf("log %q, want %q", got, tt.log)
			}
		})
	}
}

func TestWindowPaste(t *testing.T) {
	w := &windowPaste{wait: time.Second}
	w.emit = func() { go w.answered(true) }
	if !w.ask() {
		t.Error("the window takes it")
	}
	w.emit = func() { go w.answered(false) }
	if w.ask() {
		t.Error("nothing there takes it")
	}
	w.wait, w.emit = time.Millisecond, func() {}
	if w.ask() {
		t.Error("nobody answered")
	}
	w.answered(true) // too late, for nobody
}

// The menu pastes one of the recent ones into the app in front, if that one is still there.
func TestPasteRecent(t *testing.T) {
	for _, tt := range []struct {
		name string
		id   uint64
		edit func(*v1.DictationSnapshot)
		want []string
	}{
		{"one of them", 1, nil, []string{"paste Older. into Notes"}},
		{"it is gone", 9, nil, nil},
		{"another app, dictate anywhere off", 1, func(s *v1.DictationSnapshot) { s.Anywhere = false }, nil},
	} {
		t.Run(tt.name, func(t *testing.T) {
			r := newPasteLastRig(tt.edit)
			r.recent.add(recentDictation{Text: "Older."})
			r.recent.add(recentDictation{Text: "Newer."})
			r.pasteRecent(tt.id)
			if got := r.log.all(); !reflect.DeepEqual(got, tt.want) {
				t.Errorf("log %q, want %q", got, tt.want)
			}
		})
	}
}
