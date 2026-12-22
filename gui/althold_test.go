package main

import (
	"bytes"
	"encoding/binary"
	"fmt"
	"reflect"
	"testing"
	"time"
)

func ms(n int) time.Duration { return time.Duration(n) * time.Millisecond }

func flagsAt(at int, flags uint64) altEvent {
	return altEvent{Kind: altEventFlags, At: ms(at), Flags: flags}
}

func keyAt(at int, code uint32) altEvent {
	return altEvent{Kind: altEventKeyDown, At: ms(at), KeyCode: code}
}

func TestParseHoldKey(t *testing.T) {
	for in, want := range map[string]holdKeyMode{"left": holdLeft, "right": holdRight, "both": holdBoth, "either": holdBoth, "": holdBoth, "alt": holdBoth} {
		if got := parseHoldKey(in); got != want {
			t.Errorf("parseHoldKey(%q) = %d, want %d", in, got, want)
		}
	}
}

func TestAltHold(t *testing.T) {
	started := altReport{Kind: altReportStarted}
	counted := func(held int) altReport { return altReport{Kind: altReportCounted, Held: ms(held)} }
	discarded := func(why string) altReport { return altReport{Kind: altReportDiscarded, Why: why} }
	missed := func(why string) altReport {
		return altReport{Kind: altReportDiscarded, Why: why, Missed: true}
	}
	short := func(held int) altReport {
		return altReport{Kind: altReportDiscarded, Held: ms(held), Why: fmt.Sprintf("held %d ms, under 300 ms", held)}
	}
	const l, r = flagLeftAlt, flagRightAlt
	const keyWhy = "a key was pressed early in the hold"
	const esc = keyCodeEscape
	cancelled := discarded("the user cancelled it")
	locked := altReport{Kind: altReportLocked}
	click := func(at int) altEvent { return altEvent{Kind: altEventMouseDown, At: ms(at)} }
	// after is a double tap, 80 ms a tap and 100 ms between, and then what follows; tapped is
	// what it says.
	after := func(evs ...altEvent) []altEvent {
		return append([]altEvent{flagsAt(0, l), flagsAt(80, 0), flagsAt(180, l), flagsAt(260, 0)}, evs...)
	}
	tapped := func(rs ...altReport) []altReport {
		return append([]altReport{started, short(80), started, locked}, rs...)
	}

	tests := []struct {
		name   string
		mode   holdKeyMode
		noFree bool // dictation.hands_free off
		events []altEvent
		want   []altReport
	}{
		// A plain hold, for each mode.
		{name: "both: left held counts", events: []altEvent{flagsAt(0, l), flagsAt(500, 0)}, want: []altReport{started, counted(500)}},
		{name: "both: right held counts", events: []altEvent{flagsAt(0, r), flagsAt(500, 0)}, want: []altReport{started, counted(500)}},
		{name: "left: left held counts", mode: holdLeft, events: []altEvent{flagsAt(0, l), flagsAt(500, 0)}, want: []altReport{started, counted(500)}},
		{name: "left: right does nothing", mode: holdLeft, events: []altEvent{flagsAt(0, r), flagsAt(500, 0)}},
		{name: "right: right held counts", mode: holdRight, events: []altEvent{flagsAt(0, r), flagsAt(500, 0)}, want: []altReport{started, counted(500)}},
		{name: "right: left does nothing", mode: holdRight, events: []altEvent{flagsAt(0, l), flagsAt(500, 0)}},

		// The 300 ms line.
		{name: "exactly the minimum counts", events: []altEvent{flagsAt(0, l), flagsAt(300, 0)}, want: []altReport{started, counted(300)}},
		{name: "just under the minimum is discarded", events: []altEvent{flagsAt(0, l), flagsAt(299, 0)}, want: []altReport{started, short(299)}},

		// A modifier: only the first 300 ms.
		{
			name:   "a modifier in the first 300 ms cancels",
			events: []altEvent{flagsAt(0, l), flagsAt(299, l|flagShift), flagsAt(500, flagShift), flagsAt(600, 0)},
			want:   []altReport{started, discarded("Shift pressed early in the hold")},
		},
		{
			name:   "a modifier at 300 ms does not",
			events: []altEvent{flagsAt(0, l), flagsAt(300, l|flagShift), flagsAt(900, flagShift), flagsAt(950, 0)},
			want:   []altReport{started, counted(900)},
		},
		{
			name:   "a modifier long after does not",
			events: []altEvent{flagsAt(0, l), flagsAt(15700, l|flagCommand), flagsAt(15800, l), flagsAt(16000, 0)},
			want:   []altReport{started, counted(16000)},
		},
		{
			name:   "Caps Lock turned off early",
			events: []altEvent{flagsAt(0, flagCapsLock), flagsAt(10, flagCapsLock|l), flagsAt(100, l), flagsAt(500, 0)},
			want:   []altReport{started, discarded("Caps Lock pressed early in the hold")},
		},
		{
			name:   "Caps Lock left on is no modifier",
			events: []altEvent{flagsAt(0, flagCapsLock), flagsAt(10, flagCapsLock|l), flagsAt(510, flagCapsLock)},
			want:   []altReport{started, counted(500)},
		},

		// The other Option key.
		{
			name:   "both: the other side early is no cancel, and the hold lasts to the last key up",
			events: []altEvent{flagsAt(0, l), flagsAt(100, l|r), flagsAt(400, r), flagsAt(700, 0)},
			want:   []altReport{started, counted(700)},
		},
		{
			name:   "both: the other side 15.7 s in is no cancel",
			events: []altEvent{flagsAt(0, l), flagsAt(15700, l|r), flagsAt(15900, l), flagsAt(16000, 0)},
			want:   []altReport{started, counted(16000)},
		},
		{
			name: "left: the other side early cancels", mode: holdLeft,
			events: []altEvent{flagsAt(0, l), flagsAt(100, l|r), flagsAt(500, r), flagsAt(600, 0)},
			want:   []altReport{started, discarded("the other Option pressed early in the hold")},
		},
		{
			name: "left: the other side 15.7 s in does not, and only left ends it", mode: holdLeft,
			events: []altEvent{flagsAt(0, l), flagsAt(15700, l|r), flagsAt(15800, r), flagsAt(15900, 0)},
			want:   []altReport{started, counted(15800)},
		},
		{
			name: "right: the other side early cancels", mode: holdRight,
			events: []altEvent{flagsAt(0, r), flagsAt(100, l|r), flagsAt(500, l), flagsAt(600, 0)},
			want:   []altReport{started, discarded("the other Option pressed early in the hold")},
		},
		{
			name: "left: pressed with right already down is a chord", mode: holdLeft,
			events: []altEvent{flagsAt(0, r), flagsAt(100, l|r), flagsAt(900, r), flagsAt(950, 0)},
		},

		// A key that is not a modifier: the first second.
		{name: "a key early cancels", events: []altEvent{flagsAt(0, l), keyAt(100, 123), flagsAt(500, 0)}, want: []altReport{started, discarded(keyWhy)}},
		{name: "a key just under a second cancels", events: []altEvent{flagsAt(0, l), keyAt(999, 14), flagsAt(9500, 0)}, want: []altReport{started, discarded(keyWhy)}},
		{name: "a key at a second does not", events: []altEvent{flagsAt(0, l), keyAt(1000, 14), flagsAt(9500, 0)}, want: []altReport{started, counted(9500)}},
		{name: "keys long after do not", events: []altEvent{flagsAt(0, l), keyAt(9000, 14), keyAt(9100, 36), flagsAt(9500, 0)}, want: []altReport{started, counted(9500)}},

		// Escape: a shortcut's in the first 300 ms, the dictation's from then on.
		{name: "Escape cancels long after", events: []altEvent{flagsAt(0, l), keyAt(9000, esc), flagsAt(9500, 0)}, want: []altReport{started, cancelled}},
		{name: "Escape from 300 ms is the user's cancel", events: []altEvent{flagsAt(0, l), keyAt(300, esc), flagsAt(500, 0)}, want: []altReport{started, cancelled}},
		{name: "before, it is a key like any other", events: []altEvent{flagsAt(0, l), keyAt(299, esc), flagsAt(500, 0)}, want: []altReport{started, discarded(keyWhy)}},
		{
			name:   "Force Quit's Escape is not one",
			events: []altEvent{flagsAt(0, l), flagsAt(2000, l|flagCommand), {Kind: altEventKeyDown, At: ms(2100), KeyCode: esc, Flags: l | flagCommand}, flagsAt(2500, 0)},
			want:   []altReport{started, counted(2500)},
		},
		{
			name:   "after an Escape the key must come up before another hold",
			events: []altEvent{flagsAt(0, l), keyAt(2000, esc), flagsAt(2500, l|r), flagsAt(3000, 0), flagsAt(4000, l), flagsAt(4500, 0)},
			want:   []altReport{started, cancelled, started, counted(500)},
		},

		// The double tap.
		{name: "a double tap locks, and a tap ends it at its release", events: after(flagsAt(9000, l), flagsAt(9080, 0)), want: tapped(counted(8900))},
		{name: "it stays locked with nothing held", events: after(), want: tapped()},
		{name: "a pause of 300 ms is still one", events: []altEvent{flagsAt(0, l), flagsAt(80, 0), flagsAt(380, l), flagsAt(460, 0)}, want: tapped()},
		{name: "a longer one is two taps", events: []altEvent{flagsAt(0, l), flagsAt(80, 0), flagsAt(381, l), flagsAt(461, 0)}, want: []altReport{started, short(80), started, short(80)}},
		{name: "with hands-free off it is two taps", noFree: true, events: after(), want: []altReport{started, short(80), started, short(80)}},
		{name: "a second press that is held is a hold", events: []altEvent{flagsAt(0, l), flagsAt(80, 0), flagsAt(180, l), flagsAt(980, 0)}, want: []altReport{started, short(80), started, counted(800)}},
		{name: "a hold and then a tap is no double tap", events: []altEvent{flagsAt(0, l), flagsAt(500, 0), flagsAt(600, l), flagsAt(680, 0)}, want: []altReport{started, counted(500), started, short(80)}},
		{name: "both: a tap of each side", events: []altEvent{flagsAt(0, l), flagsAt(80, 0), flagsAt(180, r), flagsAt(260, 0)}, want: tapped()},
		{name: "right: its own double tap", mode: holdRight, events: []altEvent{flagsAt(0, r), flagsAt(80, 0), flagsAt(180, r), flagsAt(260, 0)}, want: tapped()},
		{name: "right: the left key's double tap is nothing", mode: holdRight, events: after()},
		{name: "a key between the taps", events: []altEvent{flagsAt(0, l), flagsAt(80, 0), keyAt(120, 14), flagsAt(180, l), flagsAt(260, 0)}, want: []altReport{started, short(80), started, short(80)}},
		{name: "a click between the taps", events: []altEvent{flagsAt(0, l), flagsAt(80, 0), click(120), flagsAt(180, l), flagsAt(260, 0)}, want: []altReport{started, short(80), started, short(80)}},
		{name: "a click in the second tap: Option+click twice", events: []altEvent{flagsAt(0, l), flagsAt(80, 0), flagsAt(180, l), click(200), flagsAt(260, 0)}, want: []altReport{started, short(80), started, short(80)}},
		{
			name:   "a modifier between the taps",
			events: []altEvent{flagsAt(0, l), flagsAt(80, 0), flagsAt(100, flagShift), flagsAt(120, 0), flagsAt(180, l), flagsAt(260, 0)},
			want:   []altReport{started, short(80), started, short(80)},
		},
		{
			name:   "a shortcut in the second tap",
			events: []altEvent{flagsAt(0, l), flagsAt(80, 0), flagsAt(180, l), keyAt(200, 123), flagsAt(260, 0)},
			want:   []altReport{started, short(80), started, discarded(keyWhy)},
		},
		{
			name:   "a disabled tap between the taps",
			events: []altEvent{flagsAt(0, l), flagsAt(80, 0), {Kind: altEventDisabledByTimeout, At: ms(100)}, flagsAt(180, l), flagsAt(260, 0)},
			want:   []altReport{started, short(80), started, short(80)},
		},

		// Locked: only a clean tap of the hold key and Escape do anything.
		{name: "keys and clicks change nothing", events: after(keyAt(300, 14), keyAt(400, 36), click(500)), want: tapped()},
		{name: "Escape discards it, from the start", events: after(keyAt(270, esc)), want: tapped(cancelled)},
		{name: "and the next press is a new hold", events: after(keyAt(5000, esc), flagsAt(6000, l), flagsAt(6500, 0)), want: tapped(cancelled, started, counted(500))},
		{name: "Option+arrow is no tap", events: after(flagsAt(5000, l), keyAt(5050, 123), flagsAt(5200, 0)), want: tapped()},
		{name: "a tap after it is", events: after(flagsAt(5000, l), keyAt(5050, 123), flagsAt(5200, 0), flagsAt(6000, l), flagsAt(6080, 0)), want: tapped(counted(5900))},
		{name: "Option+click is no tap", events: after(flagsAt(5000, l), click(5050), flagsAt(5200, 0)), want: tapped()},
		{name: "Option+Shift+V is no tap", events: after(flagsAt(5000, l), flagsAt(5050, l|flagShift), keyAt(5100, 9), flagsAt(5150, l), flagsAt(5200, 0)), want: tapped()},
		{name: "nor with Shift down first", events: after(flagsAt(5000, flagShift), flagsAt(5050, l|flagShift), flagsAt(5150, l), flagsAt(5200, 0)), want: tapped()},
		{name: "a slow tap is one too", events: after(flagsAt(5000, l), flagsAt(9000, 0)), want: tapped(counted(8820))},
		{name: "both: the other side joining a tap changes nothing", events: after(flagsAt(5000, l), flagsAt(5050, l|r), flagsAt(5100, r), flagsAt(5180, 0)), want: tapped(counted(5000))},
		{name: "both: the other side joining Option+arrow is no tap", events: after(flagsAt(5000, l), keyAt(5020, 123), flagsAt(5050, l|r), flagsAt(5100, r), flagsAt(5180, 0)), want: tapped()},
		{
			name: "right: the left key does not end it", mode: holdRight,
			events: []altEvent{flagsAt(0, r), flagsAt(80, 0), flagsAt(180, r), flagsAt(260, 0), flagsAt(5000, l), flagsAt(5080, 0), flagsAt(6000, r), flagsAt(6080, 0)},
			want:   tapped(counted(5900)),
		},
		{
			name:   "a tap disabled for a moment does not end it",
			events: after(altEvent{Kind: altEventDisabledByTimeout, At: ms(5000)}, flagsAt(6000, l), flagsAt(6080, 0)),
			want:   tapped(counted(5900)),
		},
		{name: "a third tap right away ends it", events: after(flagsAt(350, l), flagsAt(420, 0)), want: tapped(counted(240))},
		{
			name:   "the tap that ended one does not begin another",
			events: after(flagsAt(5000, l), flagsAt(5080, 0), flagsAt(5180, l), flagsAt(5260, 0)),
			want:   tapped(counted(4900), started, short(80)),
		},
		{name: "a click changes nothing", events: []altEvent{flagsAt(0, l), {Kind: altEventMouseDown, At: ms(100)}, flagsAt(500, 0)}, want: []altReport{started, counted(500)}},
		{name: "a key before the press is nothing", events: []altEvent{keyAt(0, 14), flagsAt(10, l), flagsAt(510, 0)}, want: []altReport{started, counted(500)}},
		{name: "a key after the release is nothing", events: []altEvent{flagsAt(0, l), flagsAt(500, 0), keyAt(510, 14)}, want: []altReport{started, counted(500)}},
		{name: "two keys cancel once", events: []altEvent{flagsAt(0, l), keyAt(100, 14), keyAt(200, 15), flagsAt(500, 0)}, want: []altReport{started, discarded(keyWhy)}},

		// Chords, and what a cancelled press leaves behind.
		{name: "pressed with a modifier already held starts nothing", events: []altEvent{flagsAt(0, flagControl), flagsAt(100, flagControl|l), flagsAt(600, flagControl), flagsAt(700, 0)}},
		{
			name:   "Option still down after the modifier comes up starts nothing",
			events: []altEvent{flagsAt(0, flagControl), flagsAt(100, flagControl|l), flagsAt(150, l), flagsAt(900, 0)},
		},
		{
			name:   "both: the other side going down in a cancelled press starts nothing",
			events: []altEvent{flagsAt(0, l), keyAt(50, 14), flagsAt(100, l|r), flagsAt(600, r), flagsAt(900, 0)},
			want:   []altReport{started, discarded(keyWhy)},
		},
		{
			name:   "the next press after a cancel is a new hold",
			events: []altEvent{flagsAt(0, l), keyAt(50, 14), flagsAt(100, 0), flagsAt(1000, r), flagsAt(1400, 0)},
			want:   []altReport{started, discarded(keyWhy), started, counted(400)},
		},
		{
			name:   "two holds in a row",
			events: []altEvent{flagsAt(0, l), flagsAt(400, 0), flagsAt(1000, r), flagsAt(1100, 0)},
			want:   []altReport{started, counted(400), started, short(100)},
		},

		// A tap off for a while.
		{
			name:   "disabled by timeout discards the hold",
			events: []altEvent{flagsAt(0, l), {Kind: altEventDisabledByTimeout, At: ms(100)}, flagsAt(900, 0)},
			want:   []altReport{started, missed("macOS disabled the tap (timeout)")},
		},
		{
			name:   "disabled by user input discards the hold",
			events: []altEvent{flagsAt(0, l), {Kind: altEventDisabledByUserInput, At: ms(100)}},
			want:   []altReport{started, missed("macOS disabled the tap (user input)")},
		},
		{name: "disabled while idle says nothing", events: []altEvent{{Kind: altEventDisabledByTimeout}}},
		{
			name:   "a key still down after a disabled tap cannot start a hold",
			events: []altEvent{flagsAt(0, l), {Kind: altEventDisabledByTimeout, At: ms(100)}, flagsAt(200, l|r), flagsAt(800, r), flagsAt(900, 0), flagsAt(1000, l), flagsAt(1500, 0)},
			want:   []altReport{started, missed("macOS disabled the tap (timeout)"), started, counted(500)},
		},
		{
			// A lost release is corrected by the next event's flags.
			name:   "a lost release: the next event ends the hold",
			events: []altEvent{flagsAt(0, l), flagsAt(800, flagShift)},
			want:   []altReport{started, counted(800)},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			h := altHold{mode: tt.mode, handsFree: !tt.noFree}
			var got []altReport
			for _, ev := range tt.events {
				got = append(got, h.Step(ev)...)
			}
			if len(got) == 0 && len(tt.want) == 0 {
				return
			}
			if !reflect.DeepEqual(got, tt.want) {
				t.Errorf("got  %+v\nwant %+v", got, tt.want)
			}
		})
	}
}

func TestAltHoldSetMode(t *testing.T) {
	var h altHold
	h.Step(flagsAt(0, flagLeftAlt))
	if got := h.SetMode(holdBoth); got != nil {
		t.Errorf("same mode: %+v", got)
	}
	got := h.SetMode(holdRight)
	if len(got) != 1 || got[0].Kind != altReportDiscarded {
		t.Fatalf("a hold in progress: %+v", got)
	}
	// Left is no key of the new mode, so right can start at once.
	if r := h.Step(flagsAt(100, flagLeftAlt|flagRightAlt)); len(r) != 0 {
		t.Errorf("with the old key still down it is a chord: %+v", r)
	}
	h.Step(flagsAt(200, flagLeftAlt))
	h.Step(flagsAt(300, 0))
	if r := h.Step(flagsAt(400, flagRightAlt)); len(r) != 1 || r[0].Kind != altReportStarted {
		t.Errorf("the new key: %+v", r)
	}
}

// lockedHold is a machine with a hands-free dictation running.
func lockedHold(t *testing.T) *altHold {
	t.Helper()
	h := &altHold{handsFree: true}
	for _, ev := range []altEvent{flagsAt(0, flagLeftAlt), flagsAt(80, 0), flagsAt(180, flagLeftAlt), flagsAt(260, 0)} {
		h.Step(ev)
	}
	if h.phase != phaseLocked {
		t.Fatalf("phase %d", h.phase)
	}
	return h
}

func TestAltHoldLockedFromOutside(t *testing.T) {
	t.Run("another hold key: it goes on, and the new key ends it", func(t *testing.T) {
		h := lockedHold(t)
		if got := h.SetMode(holdRight); got != nil {
			t.Fatalf("%+v", got)
		}
		h.Step(flagsAt(1000, flagLeftAlt))
		if got := h.Step(flagsAt(1080, 0)); got != nil {
			t.Errorf("the old key: %+v", got)
		}
		h.Step(flagsAt(2000, flagRightAlt))
		if got := h.Step(flagsAt(2080, 0)); len(got) != 1 || got[0].Kind != altReportCounted {
			t.Errorf("the new key: %+v", got)
		}
	})
	t.Run("nothing hears the keys any more: it counts", func(t *testing.T) {
		h := lockedHold(t)
		want := []altReport{{Kind: altReportCounted, Why: "gone"}}
		if got := h.interrupt("gone"); !reflect.DeepEqual(got, want) {
			t.Errorf("got %+v, want %+v", got, want)
		}
	})
	t.Run("its session ended: the next press is a new one", func(t *testing.T) {
		h := lockedHold(t)
		h.letGo()
		if got := h.Step(flagsAt(1000, flagLeftAlt)); len(got) != 1 || got[0].Kind != altReportStarted {
			t.Errorf("%+v", got)
		}
	})
	t.Run("its session ended under the ending tap: that press is over", func(t *testing.T) {
		h := lockedHold(t)
		h.Step(flagsAt(1000, flagLeftAlt))
		h.letGo()
		if got := h.Step(flagsAt(1080, 0)); got != nil {
			t.Errorf("the release: %+v", got)
		}
		if got := h.Step(flagsAt(1200, flagLeftAlt)); len(got) != 1 || got[0].Kind != altReportStarted {
			t.Errorf("the next: %+v", got)
		}
	})
}

func TestPumpAltEvents(t *testing.T) {
	record := func(kind, dropped uint32, flags, at uint64, key uint32) []byte {
		b := make([]byte, altRecordSize)
		binary.LittleEndian.PutUint32(b[0:], kind)
		binary.LittleEndian.PutUint32(b[4:], dropped)
		binary.LittleEndian.PutUint64(b[8:], flags)
		binary.LittleEndian.PutUint64(b[16:], at)
		binary.LittleEndian.PutUint32(b[24:], key)
		return b
	}
	in := append(record(0, 0, flagLeftAlt, 1000, 58), record(1, 2, 0, 2000, 9)...)
	in = append(in, 1, 2, 3) // a torn record ends the stream
	out := make(chan altEvent, 4)
	pumpAltEvents(bytes.NewReader(in), out)
	var got []altEvent
	for ev := range out {
		got = append(got, ev)
	}
	want := []altEvent{
		{Kind: altEventFlags, At: 1000, Flags: flagLeftAlt, KeyCode: 58},
		{Kind: altEventKeyDown, At: 2000, KeyCode: 9, Dropped: 2},
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("events\n got %+v\nwant %+v", got, want)
	}
}
