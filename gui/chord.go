package main

import (
	"errors"
	"fmt"
	"strings"
	"time"
)

// The chord that pastes the newest dictation again (docs/notes/dictation-recent.md): what a chord
// is as a system hot key, and what a press of it means.

// Carbon's modifier bits (cmdKey, shiftKey, optionKey, controlKey in HIToolbox/Events.h).
const (
	hotKeyCommand uint32 = 1 << 8
	hotKeyShift   uint32 = 1 << 9
	hotKeyOption  uint32 = 1 << 11
	hotKeyControl uint32 = 1 << 12
)

// hotKey is a chord as RegisterEventHotKey takes it. The zero value is none, as no chord is
// without a modifier.
type hotKey struct {
	Key       uint32
	Modifiers uint32
}

// chordKeyCodes are the virtual key codes of the keys a chord can name (chordKeyPattern in
// internal/command/chord.go). They are positions on a US keyboard, as the window's own keymap
// reads them (eventKey in frontend/src/keys/chord.ts).
var chordKeyCodes = map[string]uint32{
	"a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9, "b": 11,
	"q": 12, "w": 13, "e": 14, "r": 15, "y": 16, "t": 17, "o": 31, "u": 32, "i": 34, "p": 35,
	"l": 37, "j": 38, "k": 40, "n": 45, "m": 46,
	"1": 18, "2": 19, "3": 20, "4": 21, "6": 22, "5": 23, "9": 25, "7": 26, "8": 28, "0": 29,
	"=": 24, "-": 27, "]": 30, "[": 33, "'": 39, ";": 41, "\\": 42, ",": 43, "/": 44, ".": 47, "`": 50,
	"enter": 36, "tab": 48, "space": 49, "backspace": 51, "escape": 53, "delete": 117,
	"home": 115, "pageup": 116, "end": 119, "pagedown": 121,
	"arrowleft": 123, "arrowright": 124, "arrowdown": 125, "arrowup": 126,
	"f1": 122, "f2": 120, "f3": 99, "f4": 118, "f5": 96, "f6": 97, "f7": 98, "f8": 100, "f9": 101,
	"f10": 109, "f11": 103, "f12": 111,
}

// parseHotKey reads a canonical chord ("alt+shift+v"), as the daemon sends it. "" is none.
func parseHotKey(chord string) (hotKey, error) {
	if chord == "" {
		return hotKey{}, nil
	}
	parts := strings.Split(chord, "+")
	key, ok := chordKeyCodes[parts[len(parts)-1]]
	if !ok {
		return hotKey{}, fmt.Errorf("no key for the chord %q", chord)
	}
	h := hotKey{Key: key}
	for _, m := range parts[:len(parts)-1] {
		switch m {
		case "cmd":
			h.Modifiers |= hotKeyCommand
		case "shift":
			h.Modifiers |= hotKeyShift
		case "alt":
			h.Modifiers |= hotKeyOption
		case "ctrl":
			h.Modifiers |= hotKeyControl
		default:
			return hotKey{}, fmt.Errorf("unknown modifier %q", m)
		}
	}
	if h.Modifiers == 0 {
		return hotKey{}, errors.New("a chord for every app needs a modifier")
	}
	return h, nil
}

// chordHoldMin is how long the chord is held to open the picker. Under it, it was a tap.
const chordHoldMin = 200 * time.Millisecond

// chordMeaning is what a press of the chord turned out to be.
type chordMeaning int

const (
	chordNothing chordMeaning = iota
	chordTapped
	chordHeld
)

// chordPress is the chord going down and coming up, on one monotonic clock. Held is said at
// chordHoldMin, not at the release, and a release that never comes is a hold.
type chordPress struct {
	down bool
	at   time.Duration
}

func (c *chordPress) press(at time.Duration) { c.down, c.at = true, at }

// due is the clock reaching chordHoldMin after the press at at.
func (c *chordPress) due(at time.Duration) chordMeaning {
	if !c.down || c.at != at {
		return chordNothing
	}
	c.down = false
	return chordHeld
}

// release is the key coming up. A main thread that was busy may bring it before the timer, so the
// time decides.
func (c *chordPress) release(at time.Duration) chordMeaning {
	if !c.down {
		return chordNothing
	}
	c.down = false
	if at-c.at < chordHoldMin {
		return chordTapped
	}
	return chordHeld
}

// drop forgets a press: it was nobody's, or something else has answered it.
func (c *chordPress) drop() { c.down = false }
