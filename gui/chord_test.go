package main

import (
	"testing"
	"time"
)

func TestParseHotKey(t *testing.T) {
	tests := []struct {
		chord string
		want  hotKey
		err   bool
	}{
		{chord: ""},
		{chord: "alt+shift+v", want: hotKey{9, hotKeyOption | hotKeyShift}},
		{chord: "cmd+ctrl+alt+shift+f12", want: hotKey{111, hotKeyCommand | hotKeyControl | hotKeyOption | hotKeyShift}},
		{chord: "cmd+=", want: hotKey{24, hotKeyCommand}},
		{chord: "f5", err: true},
		{chord: "alt+f13", err: true},
		{chord: "hyper+v", err: true},
	}
	for _, tt := range tests {
		t.Run(tt.chord, func(t *testing.T) {
			got, err := parseHotKey(tt.chord)
			if got != tt.want || (err != nil) != tt.err {
				t.Errorf("got %+v, %v", got, err)
			}
		})
	}
}

func TestChordPress(t *testing.T) {
	const ms = time.Millisecond
	tests := []struct {
		name string
		do   func(c *chordPress) []chordMeaning
		want []chordMeaning
	}{
		{"a tap", func(c *chordPress) []chordMeaning {
			c.press(0)
			return []chordMeaning{c.release(199 * ms), c.due(0)}
		}, []chordMeaning{chordTapped, chordNothing}},
		{"held: said before the release", func(c *chordPress) []chordMeaning {
			c.press(0)
			return []chordMeaning{c.due(0), c.release(900 * ms)}
		}, []chordMeaning{chordHeld, chordNothing}},
		{"held, and the release is heard first", func(c *chordPress) []chordMeaning {
			c.press(0)
			return []chordMeaning{c.release(200 * ms), c.due(0)}
		}, []chordMeaning{chordHeld, chordNothing}},
		{"two taps: the first one's timer is not the second's", func(c *chordPress) []chordMeaning {
			c.press(0)
			first := c.release(50 * ms)
			c.press(150 * ms)
			return []chordMeaning{first, c.due(0), c.release(230 * ms)}
		}, []chordMeaning{chordTapped, chordNothing, chordTapped}},
		{"dropped", func(c *chordPress) []chordMeaning {
			c.press(0)
			c.drop()
			return []chordMeaning{c.due(0), c.release(50 * ms)}
		}, []chordMeaning{chordNothing, chordNothing}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got := tt.do(&chordPress{})
			for i := range tt.want {
				if got[i] != tt.want[i] {
					t.Errorf("got %v, want %v", got, tt.want)
				}
			}
		})
	}
}
