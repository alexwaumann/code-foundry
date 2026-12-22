package main

import (
	"context"
	"log/slog"

	"github.com/wailsapp/wails/v3/pkg/application"
)

// newPickerWindow is the picker's panel. It takes the keyboard while it shows; left is called when
// something else takes it.
func newPickerWindow(app *application.App, left func(), log *slog.Logger) *panelWindow {
	return newPanelWindow(app, log, panelOptions{
		name:  pickerName,
		title: "Recent Dictations",
		// A Vite input of its own (vite.config.ts).
		page:     "/dictation-picker.html",
		width:    pickerWidth + 2*pickerMargin,
		height:   pickerHeight + 2*pickerMargin,
		place:    pickerFrame,
		keyboard: true,
		left:     left,
	})
}

// callingWindow is the name of the window a bound method was called from.
func callingWindow(ctx context.Context) string {
	if w, ok := ctx.Value(application.WindowKey).(application.Window); ok {
		return w.Name()
	}
	return ""
}
