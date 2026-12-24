package thread

import "strings"

// A resident's conversation is the user's with it: Ember's chat. A wake about a resident tells
// the thread it wakes its name and status, and not its words: not its last message, the
// request it waits on, what its status says it asks, what its running tool works on or its
// report. A thread that sent it a message gets the answer meant for it in its own timeline
// (replies.go), which this leaves alone. The app's reads keep the rest of the chat from other
// threads (internal/api thread_ember_chat.go, internal/pageop ember_chat_kept.go).

// residentWithheld is t and d without t's words, when t is a resident.
func residentWithheld(t Thread, d wakeDetail) (Thread, wakeDetail) {
	if t.Kind != KindResident {
		return t, d
	}
	t.StatusReason, _, _ = strings.Cut(t.StatusReason, ":")
	t.BusyTool, _, _ = strings.Cut(t.BusyTool, " ")
	t.Report = Report{}
	d.lastMessage, d.silent, d.pending = "", false, nil
	return t, d
}
