//go:build mcp

package main

import (
	"fmt"
	"strconv"
	"strings"
)

// driveEvent is one event for the window (eventFor in drive_darwin.m). X and Y are points from
// the top left of the shell's web view.
type driveEvent struct {
	Type   string  `json:"type"`
	X      float64 `json:"x,omitempty"`
	Y      float64 `json:"y,omitempty"`
	DX     float64 `json:"dx,omitempty"`
	DY     float64 `json:"dy,omitempty"`
	Clicks int     `json:"clicks,omitempty"`
	Flags  uint    `json:"flags,omitempty"`
	Code   uint16  `json:"code"`
	// Chars is what the key types with its modifiers, Plain without them but Shift.
	Chars string `json:"chars"`
	Plain string `json:"plain"`
	// Repeat: the key is held, and this is not its first press.
	Repeat bool `json:"repeat,omitempty"`
}

// driveModifier is a modifier's flag (NSEventModifierFlags) and key code.
type driveModifier struct {
	flag uint
	code uint16
}

var driveModifiers = map[string]driveModifier{
	"shift": {1 << 17, 56},
	"ctrl":  {1 << 18, 59},
	"alt":   {1 << 19, 58},
	"cmd":   {1 << 20, 55},
}

// driveNamed are the keys without a character of their own: the code, and what AppKit says
// they type (NSEvent.h's function keys are in Unicode's private area).
var driveNamed = map[string]struct {
	code  uint16
	chars string
}{
	"enter": {36, "\r"}, "tab": {48, "\t"}, "space": {49, " "}, "backspace": {51, "\x7f"}, "escape": {53, "\x1b"},
	"delete": {117, "\uf728"}, "home": {115, "\uf729"}, "end": {119, "\uf72b"}, "pageup": {116, "\uf72c"}, "pagedown": {121, "\uf72d"},
	"left": {123, "\uf702"}, "right": {124, "\uf703"}, "down": {125, "\uf701"}, "up": {126, "\uf700"},
}

// driveFunctionKey is the flag AppKit sets on the arrows and their like.
const driveFunctionKey = 1 << 23

// The characters of a US keyboard by their key code, without and with Shift. A space is a code
// that types nothing here.
const (
	drivePlain   = "asdfhgzxcv bqweryt123465=97-80]ou[ip lj'k;\\,/nm.  `"
	driveShifted = "ASDFHGZXCV BQWERYT!@#$^%+(&_*)}OU{IP LJ\"K:|<?NM>  ~"
)

// driveKey is the key that types r, and whether Shift is down for it. A character that no key
// has goes with code 0: the text system reads the event's characters.
func driveKey(r rune) (code uint16, shift bool) {
	switch {
	case r == ' ':
		return 49, false
	case r == '\n':
		return 36, false
	case r == '\t':
		return 48, false
	}
	if i := strings.IndexRune(drivePlain, r); i >= 0 {
		return uint16(i), false
	}
	if i := strings.IndexRune(driveShifted, r); i >= 0 {
		return uint16(i), true
	}
	return 0, false
}

// driveText are the key strokes that type text.
func driveText(text string) []driveEvent {
	var out []driveEvent
	for _, r := range text {
		code, shift := driveKey(r)
		key := driveEvent{Type: "keyDown", Code: code, Chars: string(r), Plain: string(r)}
		if r == '\n' {
			key.Chars, key.Plain = "\r", "\r"
		}
		if shift {
			key.Flags = driveModifiers["shift"].flag
		}
		up := key
		up.Type = "keyUp"
		out = append(out, key, up)
	}
	return out
}

// driveChord are the events of a chord such as "cmd+shift+k", "escape" or "cmd++": its
// modifiers go down, then its key, and all come up again. "cmd+g*5" holds it for 5 key downs.
func driveChord(chord string) ([]driveEvent, error) {
	held := 1
	if i := strings.LastIndex(chord, "*"); i > 0 {
		if n, err := strconv.Atoi(chord[i+1:]); err == nil && n > 0 && n <= 200 {
			chord, held = chord[:i], n
		}
	}
	names := strings.Split(strings.ToLower(chord), "+")
	if strings.HasSuffix(chord, "+") {
		names = append(names[:max(len(names)-2, 0)], "+")
	}
	last := names[len(names)-1]
	var out, up []driveEvent
	var flags uint
	for _, name := range names[:len(names)-1] {
		m, ok := driveModifiers[name]
		if !ok {
			return nil, fmt.Errorf("%q in %q is not cmd, shift, alt or ctrl", name, chord)
		}
		up = append([]driveEvent{{Type: "flags", Code: m.code, Flags: flags}}, up...)
		flags |= m.flag
		out = append(out, driveEvent{Type: "flags", Code: m.code, Flags: flags})
	}
	key := driveEvent{Type: "keyDown", Flags: flags}
	if named, ok := driveNamed[last]; ok {
		key.Code, key.Chars, key.Plain = named.code, named.chars, named.chars
		if named.code > 100 {
			key.Flags |= driveFunctionKey
		}
	} else if r := []rune(last); len(r) == 1 {
		code, shift := driveKey(r[0])
		key.Code = code
		if shift {
			key.Flags |= driveModifiers["shift"].flag
		}
		key.Chars, key.Plain = last, last
		if i := strings.IndexRune(drivePlain, r[0]); i >= 0 && flags&driveModifiers["shift"].flag != 0 {
			key.Plain = driveShifted[i : i+1]
		}
		// As AppKit has it: Command types the plain letter, Control its control character.
		if flags&driveModifiers["cmd"].flag == 0 {
			key.Chars = key.Plain
		}
		if flags&driveModifiers["ctrl"].flag != 0 && r[0] >= 'a' && r[0] <= 'z' {
			key.Chars = string(r[0] & 0x1f)
		}
	} else {
		return nil, fmt.Errorf("no key %q in %q", last, chord)
	}
	release := key
	release.Type = "keyUp"
	for range held {
		out = append(out, key)
		key.Repeat = true
	}
	return append(append(out, release), up...), nil
}
