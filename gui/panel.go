package main

// A panel is a small window of the host's own above every app, which shows without bringing
// Code Foundry to the front: the dictation overlay's plate (overlay.go) and the picker of recent
// dictations (picker.go). What they share is here and in panel_darwin.go; what each shows and
// when is its own.

// panelRect is a rectangle in AppKit's screen space: points, y up, the origin at its
// bottom left.
type panelRect struct {
	X, Y, Width, Height float64
}

func (r panelRect) top() float64 { return r.Y + r.Height }

// panelScreen is one NSScreen.
type panelScreen struct {
	Frame   panelRect
	Visible panelRect
	// SafeTop is safeAreaInsets.top: the notch's height, 0 on a flat screen.
	SafeTop float64
}

// panelScreenAt is the screen with the pointer, else the first (the primary).
// NSEvent.mouseLocation's y runs up to and including a screen's top, so the top edge
// belongs to the screen. screens must not be empty.
func panelScreenAt(screens []panelScreen, x, y float64) panelScreen {
	for _, s := range screens {
		f := s.Frame
		if x >= f.X && x < f.X+f.Width && y >= f.Y && y <= f.top() {
			return s
		}
	}
	return screens[0]
}
