package thread

import "strings"

// Which threads need the user, and what for: decided here once, from the thread alone, so that
// every place that counts them (the sidebar's Needs you and its counts, a space tab, the Dock
// badge, the arrival of an ask, Ember's slot, thread.list for a page or the CLI) counts the same
// threads. Each picks among the kinds: Needs you takes those that wait for an answer
// (Need.Answer); the Dock takes them all, so a finished turn counts there and not in Needs you.
//
// What a thread needs comes from its status, as Claude and the app set it (stream_status.go,
// the overlay in waiting.go). It needs nothing:
//
//   - when its conversation is gone (TranscriptMissing): nothing the user does there answers it;
//   - when it is archived: the user is done with it;
//   - when it is snoozed or saved for later, unless it waits for an answer: a message from
//     another thread can start one that is snoozed, and its ask stands while the snooze holds.
//
// A thread that another thread made needs the user as any other: whether the user is the one to
// see it is the sidebar's rule (sidebar.go), which a place applies as it lists threads. Its
// asks also stand on the thread above it (appask.go, passup.go), and Ember's slot counts those
// of its own team.

// Need is what a thread needs the user for; NeedNone when nothing.
type Need string

// Needs.
const (
	NeedNone Need = ""
	// NeedPermission: Claude asks for a yes to use a tool. Rows from before rendered threads
	// read a plan to approve or a folder to trust this way.
	NeedPermission Need = "permission"
	// NeedQuestion: Claude asks a question, its own or one that a thread it made passed up.
	NeedQuestion Need = "question"
	// NeedRequest: a request of the app's own (appask.go), its own or that of a thread below it.
	NeedRequest Need = "request"
	// NeedDone: a turn ended, and the user has not seen it. The contract's word for what ended
	// well (docs/CONTRACT.md), where the status reason says finished.
	NeedDone Need = "done"
	// NeedFailed: a turn ended in an error of Claude's API, and the user has not seen it.
	NeedFailed Need = "failed"
	// NeedWoke: its snooze ended (ReasonSnoozeEnded).
	NeedWoke Need = "woke"
	// NeedBudget: its turn was stopped at its budget (ReasonBudgetReached).
	NeedBudget Need = "budget"
	// NeedOther: anything else to look at: its wakes are dropped (ReasonWakeLimit), or a
	// reason that older versions left on a row.
	NeedOther Need = "other"
)

// Answer reports whether a thread with this need waits for the user's answer: a permission, a
// question or a request. The others are something to look at.
func (n Need) Answer() bool {
	return n == NeedPermission || n == NeedQuestion || n == NeedRequest
}

// Needs is what t needs the user for (Need), NeedNone when nothing.
func (t Thread) Needs() Need {
	if t.Status != StatusNeedsAttention || t.TranscriptMissing || !t.ArchivedAt.IsZero() {
		return NeedNone
	}
	n := needOf(t.StatusReason)
	if n == NeedPermission && t.AppAskShown {
		n = NeedRequest
	}
	if t.Snoozed() && !n.Answer() {
		return NeedNone
	}
	return n
}

// needOf is the need that a status reason of StatusNeedsAttention stands for. The reasons that
// only rows from before rendered threads have (a screen's dialogs) are read as they were then.
func needOf(reason string) Need {
	head, _, _ := strings.Cut(reason, ":")
	switch strings.TrimSpace(head) {
	case "permission", "waiting for approval", "plan", "trust":
		return NeedPermission
	case "question", "waiting for input":
		return NeedQuestion
	case "finished":
		return NeedDone
	case "error":
		return NeedFailed
	case ReasonSnoozeEnded:
		return NeedWoke
	case ReasonBudgetReached:
		return NeedBudget
	}
	return NeedOther
}
