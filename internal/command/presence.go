package command

import (
	"fmt"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/presence"
)

// PresenceDeps say whether the user is looking at the app, and at a thread, for what a thread
// is told of the app (daemon.capabilities --group presence). A nil field reads as no GUI.
type PresenceDeps struct {
	// Presence is the daemon's presence now (presence.Tracker.Current, which the GUI
	// windows' visibility and focus write).
	Presence func() presence.State
	// Windows is the number of GUI windows connected now.
	Windows func() int
	// Viewed reports whether a GUI view shows a thread now (it holds the thread's
	// WatchThread stream).
	Viewed func(threadID string) bool
}

// PresenceResult is what a thread is told of the app's windows.
type PresenceResult struct {
	// State is how present the app is: "none" (no window), "background" (every window
	// hidden: minimized, on another desktop or fully covered by other windows),
	// "foreground" (a window is at least partly visible).
	State PresenceState `json:"state"`
	// Attended: a visible window has focus; the user is looking at the app.
	Attended bool `json:"attended"`
	// Windows is the number of GUI windows connected.
	Windows int `json:"windows"`
	// ThreadID is the thread Viewed is about; left out with none.
	ThreadID string `json:"threadId,omitempty"`
	// Viewed: a window has the thread open now, attended or not, on screen or not (see State).
	Viewed bool `json:"viewed"`
}

// PresenceState is how present the app is.
type PresenceState string

// Values are a PresenceState's words, least present first.
func (PresenceState) Values() []string { return []string{"none", "background", "foreground"} }

// presenceWords say what each presence kind means, for the text output.
var presenceWords = map[presence.Kind]string{
	presence.None:       "no app window is open",
	presence.Background: "the app's windows are hidden, minimized or covered",
	presence.Foreground: "an app window is visible, another app is in front",
}

// formatPresence is what a thread is told of the app's windows:
//
//	presence: foreground+attended (the user is looking at the app)
//	windows: 1
//	thread s-…: viewed (a window shows it)
//
// A thread viewed while no window is visible (background) is open in a window the user
// cannot see.
func formatPresence(st presence.State, r PresenceResult) string {
	what := presenceWords[st.Kind]
	if st.Attended {
		what = "the user is looking at the app"
	}
	var b strings.Builder
	fmt.Fprintf(&b, "presence: %s (%s)\nwindows: %d", st, what, r.Windows)
	switch {
	case r.ThreadID == "":
	case r.Viewed && st.Kind == presence.Foreground:
		fmt.Fprintf(&b, "\nthread %s: viewed (a window shows it)", r.ThreadID)
	case r.Viewed:
		fmt.Fprintf(&b, "\nthread %s: viewed (a window has it open; the window is hidden or covered)", r.ThreadID)
	default:
		fmt.Fprintf(&b, "\nthread %s: not viewed (no window shows it)", r.ThreadID)
	}
	return b.String()
}
