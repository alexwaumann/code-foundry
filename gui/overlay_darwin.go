package main

import (
	"log/slog"

	"github.com/wailsapp/wails/v3/pkg/application"
)

// overlayWindow is the overlay's panel: the mouse goes through it, and the page does its own
// fading.
type overlayWindow struct{ *panelWindow }

func newOverlayWindow(app *application.App, log *slog.Logger) overlayWindow {
	return overlayWindow{newPanelWindow(app, log, panelOptions{
		name:  "dictation-overlay",
		title: "Code Foundry Dictation",
		// A Vite input of its own (vite.config.ts).
		page:   "/dictation-overlay.html",
		width:  overlayWindowWidth,
		height: overlayWindowHeight,
		place:  overlayFrame,
	})}
}

// show orders the panel in and hands the page the session. A page still loading asks for
// the session itself (OverlayService.PageReady).
func (o overlayWindow) show(sessionID string) {
	if o.panelWindow.show() {
		o.emit(EventOverlayBegin, sessionID)
	}
}
