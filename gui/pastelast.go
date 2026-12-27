package main

import (
	"context"
	"log/slog"
	"sync/atomic"
	"time"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
)

// Paste last: a chord in every app, ⌥⇧V unless the user chose another, pastes the newest
// dictation again when tapped and opens the picker of recent ones when held. After Hex's
// src/paste/gesture.rs and src/dictation/paste_last.rs (anomalyco/hex, MIT; the notice is in
// frontend/public/HEX-LICENSE.md). The two commands of the window (dictation.paste-last,
// dictation.recent.open) do the same.

// hotKeys is the system's hot key (macHotKeys; a fake in tests).
type hotKeys interface {
	// listen has fn called for each press and release. fn returns at once.
	listen(fn func(down bool, at time.Duration))
	// set makes h the hot key, in place of the last. clear leaves none.
	set(h hotKey) error
	clear()
}

// chordHold is what the chord needs of the hold key (holdService).
type chordHold interface {
	takeChord(at time.Duration) bool
	pasteAgain(text string, into frontApp)
}

// recentPicker is the picker (PickerService).
type recentPicker interface {
	open()
	// close hides it, and says whether it was open.
	close() bool
}

type pasteLastEvent struct {
	down bool
	at   time.Duration
}

// pasteLastService follows the chord. The fields from snap down belong to the goroutine in run,
// except snap, which the commands read too.
type pasteLastService struct {
	log     *slog.Logger
	recent  *recentDictations
	hold    chordHold
	picker  recentPicker
	keys    hotKeys
	selfPID int
	// frontmost is the app in front.
	frontmost func() frontApp
	// windowTakes has our own window get ready for a paste, and says whether something in it takes
	// one (windowPaste).
	windowTakes func() bool
	after       func(d time.Duration, f func())

	events chan pasteLastEvent
	dues   chan time.Duration
	sync   chan struct{}
	active atomic.Bool // Code Foundry is the active app
	snap   atomic.Pointer[v1.DictationSnapshot]
	// off: the user turned the chord or dictation off since the last follow, which may only see
	// the snapshot after it.
	off atomic.Bool

	press   chordPress
	set     hotKey
	refused hotKey // could not be set: not tried again until the user changes the setting
}

func (s *pasteLastService) init() {
	s.after = func(d time.Duration, f func()) { time.AfterFunc(d, f) }
	s.events = make(chan pasteLastEvent, 16)
	s.dues = make(chan time.Duration, 4)
	s.sync = make(chan struct{}, 1)
}

// observe and lost make it an observer of the dictation watcher. The daemon's last word stands
// while it is away.
func (s *pasteLastService) observe(_ dictationConn, snap *v1.DictationSnapshot) {
	s.snap.Store(snap)
	if !snap.GetEnabled() || snap.GetPasteLastChord() == "" {
		s.off.Store(true)
	}
	s.wake()
}

func (s *pasteLastService) lost() {}

// setActive says whether Code Foundry is the active app.
func (s *pasteLastService) setActive(on bool) {
	s.active.Store(on)
	s.wake()
}

func (s *pasteLastService) wake() {
	select {
	case s.sync <- struct{}{}:
	default:
	}
}

// run is the service's loop, until ctx ends.
func (s *pasteLastService) run(ctx context.Context) {
	s.keys.listen(func(down bool, at time.Duration) {
		select {
		case s.events <- pasteLastEvent{down, at}:
		default:
		}
	})
	for {
		select {
		case <-ctx.Done():
			return
		case <-s.sync:
			s.follow()
		case ev := <-s.events:
			s.event(ev)
		case at := <-s.dues:
			s.act(s.press.due(at))
		}
	}
}

// wanted is the chord to listen for now, "" for none. With dictation.anywhere off it is only ours
// while Code Foundry is in front: elsewhere it stays what the app in front makes of it.
func wantedChord(snap *v1.DictationSnapshot, active bool) string {
	if !snap.GetEnabled() || !snap.GetAnywhere() && !active {
		return ""
	}
	return snap.GetPasteLastChord()
}

// follow sets the hot key that the settings and the app in front ask for.
func (s *pasteLastService) follow() {
	if s.off.Swap(false) {
		// Turned on again, the same chord gets another try. Another app coming to the front is no
		// reason for one.
		s.refused = hotKey{}
	}
	chord := wantedChord(s.snap.Load(), s.active.Load())
	want, err := parseHotKey(chord)
	if err != nil {
		s.log.Warn("dictation: the chord of paste last", "err", err)
	}
	if want == s.set || want != (hotKey{}) && want == s.refused {
		return
	}
	s.press.drop()
	if want == (hotKey{}) {
		s.keys.clear()
		s.set = want
		return
	}
	if err := s.keys.set(want); err != nil {
		// Another app may have it for itself. The commands still work.
		s.log.Warn("dictation: no hot key for paste last", "chord", chord, "err", err)
		s.set, s.refused = hotKey{}, want
		return
	}
	s.set, s.refused = want, hotKey{}
}

func (s *pasteLastService) event(ev pasteLastEvent) {
	if !ev.down {
		s.act(s.press.release(ev.at))
		return
	}
	s.press.drop()
	// The Option of the chord may have started a hold, which this press ends.
	if !s.hold.takeChord(ev.at) {
		return
	}
	if s.picker.close() {
		return
	}
	s.press.press(ev.at)
	s.after(chordHoldMin, func() { s.dues <- ev.at })
}

func (s *pasteLastService) act(m chordMeaning) {
	switch m {
	case chordTapped:
		go s.pasteLast()
	case chordHeld:
		go s.openPicker()
	case chordNothing:
	}
}

// allowed: with dictation.anywhere off, nothing here acts in another app.
func (s *pasteLastService) allowed(front frontApp) bool {
	snap := s.snap.Load()
	return snap.GetEnabled() && (snap.GetAnywhere() || front.PID == s.selfPID)
}

// pasteLast is dictation.paste-last. With nothing to paste, the picker says so.
func (s *pasteLastService) pasteLast() {
	front := s.frontmost()
	if !s.allowed(front) {
		return
	}
	d, ok := s.recent.newest()
	if !ok {
		s.picker.open()
		return
	}
	s.pasteInto(d.Text, front)
}

// pasteRecent pastes the recent dictation id, for the menu. Nothing if it is gone.
func (s *pasteLastService) pasteRecent(id uint64) {
	front := s.frontmost()
	if d, ok := s.recent.get(id); ok && s.allowed(front) {
		s.pasteInto(d.Text, front)
	}
}

// openPicker is dictation.recent.open.
func (s *pasteLastService) openPicker() {
	if s.allowed(s.frontmost()) {
		s.picker.open()
	}
}

// pasteInto pastes text into the app the user was in. In Code Foundry it goes where a hold's
// words would: the composer, or the text field that has the keyboard. Where nothing takes it, it
// waits on the clipboard, as a hold's words do.
func (s *pasteLastService) pasteInto(text string, into frontApp) {
	if into.PID == s.selfPID && !s.windowTakes() {
		into = frontApp{}
	}
	s.hold.pasteAgain(text, into)
}
