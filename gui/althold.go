package main

import (
	"encoding/binary"
	"fmt"
	"io"
	"strings"
	"time"
)

// The bits of a CGEvent's flags that the hold reads. The two Alt bits are the
// device-dependent ones (NX_DEVICELALTKEYMASK, NX_DEVICERALTKEYMASK): the generic Alternate
// flag cannot tell the sides apart.
const (
	flagLeftAlt  uint64 = 0x20
	flagRightAlt uint64 = 0x40
	flagCapsLock uint64 = 0x10000
	flagShift    uint64 = 0x20000
	flagControl  uint64 = 0x40000
	flagCommand  uint64 = 0x100000
	flagFn       uint64 = 0x800000

	// heldModifiers are the modifiers that are down only while held. Caps Lock is not one:
	// it stays set once on, so only a change in it means the key was pressed.
	heldModifiers = flagShift | flagControl | flagCommand | flagFn
)

const (
	// altHoldMin is how long the key must stay down to count. Under it, it was a tap. It is
	// also how long a modifier can still cancel the hold, and from then on an Escape is the
	// hold's own.
	altHoldMin = 300 * time.Millisecond
	// altKeyCancels is how long any other key can still cancel the hold.
	altKeyCancels = time.Second
	// altDoubleTap is the longest pause between two taps that make a double tap.
	altDoubleTap = 300 * time.Millisecond

	// keyCodeEscape is kVK_Escape. althold_darwin.go has it too.
	keyCodeEscape uint32 = 53
)

// altEventKind matches cfAltRecord's kind in althold_darwin.go.
type altEventKind uint32

const (
	altEventFlags altEventKind = iota
	altEventKeyDown
	altEventDisabledByTimeout
	altEventDisabledByUserInput
	altEventMouseDown // any button: no hold ends with it, but it is no tap either, and ends a continuation
)

// altEvent is one event from the tap.
type altEvent struct {
	Kind    altEventKind
	At      time.Duration // on a monotonic clock
	Flags   uint64
	KeyCode uint32
	Dropped uint32 // records lost to a full pipe just before this one
}

// altRecordSize is sizeof(cfAltRecord).
const altRecordSize = 32

// decodeAltRecord reads one cfAltRecord (arm64 is little-endian).
func decodeAltRecord(b []byte) altEvent {
	return altEvent{
		Kind:    altEventKind(binary.LittleEndian.Uint32(b[0:])),
		Dropped: binary.LittleEndian.Uint32(b[4:]),
		Flags:   binary.LittleEndian.Uint64(b[8:]),
		At:      time.Duration(binary.LittleEndian.Uint64(b[16:])),
		KeyCode: binary.LittleEndian.Uint32(b[24:]),
	}
}

// pumpAltEvents reads the tap's pipe until it ends, then closes out.
func pumpAltEvents(r io.Reader, out chan<- altEvent) {
	defer close(out)
	var b [altRecordSize]byte
	for {
		if _, err := io.ReadFull(r, b[:]); err != nil {
			return
		}
		out <- decodeAltRecord(b[:])
	}
}

// holdKeyMode is dictation.hold_key: which Option key, or keys, make a hold.
type holdKeyMode int

const (
	holdBoth holdKeyMode = iota // either Option key: the zero value, as the setting's default
	holdLeft
	holdRight
)

// parseHoldKey reads dictation.hold_key. The daemon validates it; anything else (an older
// daemon sends "") reads as the default.
func parseHoldKey(s string) holdKeyMode {
	switch s {
	case "left":
		return holdLeft
	case "right":
		return holdRight
	}
	return holdBoth
}

// altReportKind is what happened to a hold.
type altReportKind int

const (
	altReportStarted   altReportKind = iota // the key went down: open the session
	altReportLocked                         // it was a double tap: the session goes on with nothing held
	altReportDiscarded                      // the dictation is over and does not count, because of Why
	altReportCounted                        // the dictation is over and counts
)

// altReport is one thing the machine has to say. Every Started is followed by exactly one
// Discarded or Counted, unless letGo comes first; a Locked may come in between. Why never
// names a key: logs must not read as a keylogger's.
type altReport struct {
	Kind altReportKind
	Held time.Duration // on Counted by the keys, and on a Discarded that came at the release
	Why  string        // on Discarded, and on a Counted the keys did not make
	// Asked, on Started: the menu asked for it, not a key.
	Asked bool
	// Missed, on Discarded: not the user's doing, the keys just cannot be heard any more.
	Missed bool
}

// holdPhase is where a press has got to.
type holdPhase int

const (
	phaseIdle    holdPhase = iota // nothing down that matters
	phaseHolding                  // a hold runs
	phaseLocked                   // a hands-free dictation runs: nothing needs to be held
	phaseWaiting                  // this press will not start or count: wait for the keys to come up
)

// altHold decides whether the hold key was held, as a dictation, or double-tapped, for one
// that goes on with nothing held. The rules start from Hex's (src/suppression/hotkey.rs);
// what differs is on purpose: after one second no key cancels, Return included; Escape
// discards a hands-free dictation, since otherwise the only way out of a mistake is to
// paste it; and the pause and the second tap of a double tap have 300 ms each.
//
//   - A clean press starts the hold at once, so the session opens on the press. With other
//     modifiers already down it was a chord, and nothing starts.
//   - holdBoth runs from the first key down to the last key up, and the other side going
//     down at any time changes nothing. For holdLeft and holdRight the other side is a
//     modifier like any other.
//   - A modifier cancels a hold in its first altHoldMin, any other key in its first
//     altKeyCancels: Option plus a key is a shortcut the user meant, so Option+arrow and
//     Option+letter stay what they were. Later, only Escape does.
//   - A hold shorter than altHoldMin is a tap, and discarded at the release. A second tap
//     within altDoubleTap locks its session instead.
//   - Locked, a clean tap of the hold key ends it, at the release: Option on its way to a
//     shortcut is not a tap. Escape discards it, and nothing else does anything.
//
// It only observes: the zero value is ready, and nothing here touches the event stream.
// The Alts' state comes from each event's flags, not from counting edges, so an event lost
// to a full pipe or a disabled tap is corrected by the next one.
type altHold struct {
	mode holdKeyMode
	// handsFree is dictation.hands_free: a double tap locks.
	handsFree   bool
	left, right bool
	flags       uint64 // as of the last flags event

	phase holdPhase
	since time.Duration // when it began
	// clicked: a mouse button went down during this hold, so it is no tap.
	clicked bool
	// second: this hold began as the second tap of a double tap.
	second bool
	// tapped: the last thing that happened was a tap, over at tapAt.
	tapped bool
	tapAt  time.Duration
	// ending: locked, and the hold key is down with nothing else touched since.
	ending bool
}

// SetMode changes which keys make a hold. A hold in progress is discarded; a locked
// dictation goes on, and a tap of the new key ends it.
func (h *altHold) SetMode(m holdKeyMode) []altReport {
	if m == h.mode {
		return nil
	}
	if h.phase == phaseLocked {
		h.mode, h.ending = m, false
		return nil
	}
	out := h.interrupt("the hold key setting changed")
	h.mode = m
	h.settle()
	return out
}

// Step feeds one event in and says what it meant, in order.
func (h *altHold) Step(ev altEvent) []altReport {
	switch ev.Kind {
	case altEventKeyDown:
		return h.key(ev)
	case altEventMouseDown:
		h.tapped, h.clicked, h.ending = false, true, false
	case altEventFlags:
		return h.flagsChanged(ev)
	case altEventDisabledByTimeout:
		return h.missed("macOS disabled the tap (timeout)")
	case altEventDisabledByUserInput:
		return h.missed("macOS disabled the tap (user input)")
	}
	return nil
}

// key is a key that is not a modifier going down.
func (h *altHold) key(ev altEvent) []altReport {
	h.tapped, h.ending = false, false
	// With Command it is Force Quit's.
	escape := ev.KeyCode == keyCodeEscape && ev.Flags&flagCommand == 0
	switch h.phase {
	case phaseHolding:
		switch held := ev.At - h.since; {
		case escape && held >= altHoldMin:
			return h.cancel("the user cancelled it")
		case held < altKeyCancels:
			return h.cancel("a key was pressed early in the hold")
		}
	case phaseLocked:
		if escape {
			h.settle()
			return []altReport{{Kind: altReportDiscarded, Why: "the user cancelled it"}}
		}
	}
	return nil
}

func (h *altHold) flagsChanged(ev altEvent) []altReport {
	wasLeft, wasRight := h.left, h.right
	pressed := ev.Flags &^ h.flags & heldModifiers
	pressed |= (ev.Flags ^ h.flags) & flagCapsLock
	h.flags = ev.Flags
	h.left, h.right = ev.Flags&flagLeftAlt != 0, ev.Flags&flagRightAlt != 0
	if h.mode == holdLeft && h.right && !wasRight {
		pressed |= flagRightAlt
	}
	if h.mode == holdRight && h.left && !wasLeft {
		pressed |= flagLeftAlt
	}
	if pressed != 0 {
		h.tapped, h.ending = false, false
	}

	switch h.phase {
	case phaseIdle:
		switch {
		case h.cleanPress(wasLeft, wasRight):
			return h.begin(ev.At)
		case !h.keysUp():
			h.phase = phaseWaiting
		}
	case phaseHolding:
		if h.keysUp() {
			return h.release(ev.At)
		}
		if pressed != 0 && ev.At-h.since < altHoldMin {
			return h.cancel(modifierNames(pressed) + " pressed early in the hold")
		}
	case phaseLocked:
		if h.ending && h.keysUp() {
			h.settle()
			return []altReport{{Kind: altReportCounted, Held: ev.At - h.since}}
		}
		if h.cleanPress(wasLeft, wasRight) {
			h.ending = true
		}
	case phaseWaiting:
		if h.keysUp() {
			h.phase = phaseIdle
		}
	}
	return nil
}

// cleanPress reports whether the hold key just went down, with no other modifier held: with
// one, it was a chord.
func (h *altHold) cleanPress(wasLeft, wasRight bool) bool {
	if h.flags&heldModifiers != 0 {
		return false
	}
	switch h.mode {
	case holdLeft:
		return h.left && !wasLeft && !h.right
	case holdRight:
		return h.right && !wasRight && !h.left
	}
	return !h.keysUp() && !wasLeft && !wasRight
}

func (h *altHold) begin(at time.Duration) []altReport {
	h.second = h.handsFree && h.tapped && at-h.tapAt <= altDoubleTap
	h.phase, h.since, h.tapped, h.clicked = phaseHolding, at, false, false
	return []altReport{{Kind: altReportStarted}}
}

// start begins a dictation that no key was pressed for, locked from its start. Nothing while one
// runs.
func (h *altHold) start(at time.Duration) []altReport {
	if h.phase == phaseHolding || h.phase == phaseLocked {
		return nil
	}
	out := h.begin(at)
	out[0].Asked = true
	return append(out, h.lock()...)
}

// stop is the tap that ends a locked dictation, without the tap.
func (h *altHold) stop(at time.Duration) []altReport {
	if h.phase != phaseLocked {
		return nil
	}
	h.settle()
	return []altReport{{Kind: altReportCounted, Held: at - h.since}}
}

// lock lets the running session go on with nothing held.
func (h *altHold) lock() []altReport {
	h.phase, h.ending = phaseLocked, false
	return []altReport{{Kind: altReportLocked}}
}

// keysUp reports whether nothing of a press this mode cares about is still down.
func (h *altHold) keysUp() bool {
	switch h.mode {
	case holdLeft:
		return !h.left
	case holdRight:
		return !h.right
	}
	return !h.left && !h.right
}

func (h *altHold) release(at time.Duration) []altReport {
	held := at - h.since
	tap := held < altHoldMin && !h.clicked && h.flags&heldModifiers == 0
	if tap && h.second {
		return h.lock()
	}
	h.settle()
	h.tapped, h.tapAt = tap, at
	if held < altHoldMin {
		return []altReport{{
			Kind: altReportDiscarded,
			Held: held,
			Why:  fmt.Sprintf("held %d ms, under %d ms", held.Milliseconds(), altHoldMin.Milliseconds()),
		}}
	}
	return []altReport{{Kind: altReportCounted, Held: held}}
}

// cancel discards the hold now. The press still has to end before another can start.
func (h *altHold) cancel(why string) []altReport {
	h.phase = phaseWaiting
	return []altReport{{Kind: altReportDiscarded, Why: why}}
}

// missed is a while in which events went by unseen, over now. The release of a hold may have
// been one of them, so a hold ends. A locked dictation waits for no release and goes on.
func (h *altHold) missed(why string) []altReport {
	if h.phase == phaseLocked {
		h.ending = false
		return nil
	}
	return h.interrupt(why)
}

// interrupt ends whatever was going on, as nothing more will be heard. A hold is discarded,
// as its release may have gone by. A locked dictation counts: nobody let go of anything.
// What is known of the keys stays, so a key still down cannot read as a new press.
func (h *altHold) interrupt(why string) []altReport {
	var out []altReport
	switch h.phase {
	case phaseHolding:
		out = []altReport{{Kind: altReportDiscarded, Why: why, Missed: true}}
	case phaseLocked:
		out = []altReport{{Kind: altReportCounted, Why: why}}
	}
	h.letGo()
	return out
}

// letGo is for a dictation that ended by itself: the next press is a new one.
func (h *altHold) letGo() {
	h.tapped = false
	h.settle()
}

// settle leaves a press behind: idle, or waiting for what is still down.
func (h *altHold) settle() {
	h.phase, h.ending = phaseIdle, false
	if !h.keysUp() {
		h.phase = phaseWaiting
	}
}

// modifierNames names the modifier bits in bits. flagLeftAlt and flagRightAlt stand for the
// Option key that is not the hold key.
func modifierNames(bits uint64) string {
	var names []string
	for _, m := range []struct {
		bit  uint64
		name string
	}{
		{flagShift, "Shift"},
		{flagControl, "Control"},
		{flagCommand, "Command"},
		{flagFn, "Fn"},
		{flagCapsLock, "Caps Lock"},
		{flagLeftAlt | flagRightAlt, "the other Option"},
	} {
		if bits&m.bit != 0 {
			names = append(names, m.name)
		}
	}
	return strings.Join(names, "+")
}
