package main

import (
	"fmt"
	"testing"
)

// NativePage's windowed waits for on to be true: a 1 there let every app chord pressed in a page in
// full screen run at once, behind WebKit's window, and what it opened then closed that window
// before the page was back.
func TestFullscreenPacketSaysOnAsABoolean(t *testing.T) {
	for _, tc := range []struct {
		name  string
		state int
		want  string
	}{
		{"not in full screen", 0, `{"on":false,"type":"fullscreen"}`},
		{"entering", 1, `{"on":true,"type":"fullscreen"}`},
		{"in full screen", 2, `{"on":true,"type":"fullscreen"}`},
		{"exiting", 3, `{"on":true,"type":"fullscreen"}`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := fullscreenPacket(tc.state); got != tc.want {
				t.Fatalf("packet = %s, want %s", got, tc.want)
			}
		})
	}
}

// The window takes a page out of full screen with the document's exitFullscreen as WebKit made it
// (pagefullscreen.js), in the page's isolated world: what a page puts in its own world, a
// fullscreenElement or an exitFullscreen, changes nothing of that.
func TestPageCannotChangeHowTheWindowEndsItsFullscreen(t *testing.T) {
	runOnMainThread(t, "page-world-exit")
}

func init() {
	onMainThread["page-world-exit"] = func() error {
		// The same script in the page's world runs the page's own: the page is what this test needs.
		if n := pageExitCalls(fullscreenExitScript, true); n < 1 {
			return fmt.Errorf("in the page's world the page's exitFullscreen ran %d times, want some", n)
		}
		if n := pageExitCalls(fullscreenExitScript, false); n != 0 {
			return fmt.Errorf("the window's way out of full screen ran the page's own exitFullscreen (%d)", n)
		}
		return nil
	}
}
