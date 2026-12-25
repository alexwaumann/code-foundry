package command

import "github.com/alexwaumann/code-foundry/internal/presence"

// PresenceDeps say whether the user has a thread open in a window. A nil field reads as no GUI.
type PresenceDeps struct {
	// Viewed reports whether a GUI view shows a thread now (it holds the thread's
	// WatchThread stream).
	Viewed func(threadID string) bool
}

// presenceWords say what each presence kind means, for app.status's text.
var presenceWords = map[presence.Kind]string{
	presence.None:       "no app window is open",
	presence.Background: "the app's windows are hidden, minimized or covered",
	presence.Foreground: "an app window is visible, another app is in front",
}
