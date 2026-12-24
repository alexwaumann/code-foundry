package command

import (
	layoutstore "github.com/alexwaumann/code-foundry/internal/store/layout"
	"github.com/alexwaumann/code-foundry/internal/store/notification"
)

// A notification that notification.post puts up about a thread, without a key of its own, is
// the thread's request for the user's eyes. A thread waiting on its subscriptions sorts under
// Working, where the user rarely looks; this is its one quiet way to be seen without a status
// change. It has the fixed key notification.LookKey(thread): one per thread, a second post
// replaces the first in place. The app decides whether it is needed: with the thread's own tab
// open in the space the user's window shows, nothing is posted. The daemon withdraws it when the
// user sees the thread or the thread's turn ends needing them (internal/daemon/thread_look.go).

// ThreadOnScreen reports whether thread id's own tab is open in the space the user's window
// shows; false without a layout.
func ThreadOnScreen(snap *layoutstore.Snapshot, id string) bool {
	if snap == nil || snap.State == nil {
		return false
	}
	sp := snap.State.ThreadTabSpace(id)
	return sp != "" && sp == snap.State.CurrentSpace
}

// lookMessage says what a post about a thread did.
func lookMessage(res notification.PostResult) string {
	n := res.Notification
	switch {
	case res.Outcome == notification.OutcomeUpdated:
		return "updated the request to look in place (" + n.ID + ")"
	case res.Outcome == notification.OutcomeUnchanged && n.State == notification.StateActive:
		return "already asking the user to look with these words (" + n.ID + ")"
	case res.Outcome == notification.OutcomeUnchanged:
		return "the user " + string(n.State) + " this request already (" + n.ID + "); new words ask again"
	case res.Outcome == notification.OutcomeScheduled:
		return "will ask the user to look at " + n.ShowAt.Local().Format("15:04") + " (" + n.ID + ")"
	}
	return "asked the user to look: the bell and this thread's row show it until they open the thread (" + n.ID + ")"
}
