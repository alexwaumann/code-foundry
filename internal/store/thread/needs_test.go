package thread

import (
	"testing"
	"time"
)

func TestNeeds(t *testing.T) {
	at := time.Date(2026, 12, 25, 9, 0, 0, 0, time.UTC)
	asking := func(reason string) Thread { return Thread{Status: StatusNeedsAttention, StatusReason: reason} }
	with := func(th Thread, f func(*Thread)) Thread { f(&th); return th }
	for _, c := range []struct {
		name   string
		thread Thread
		want   Need
		answer bool
	}{
		{"a permission", asking("permission: Bash ls"), NeedPermission, true},
		{"a question", asking("question: Which one?"), NeedQuestion, true},
		{"a passed-up question", asking("question: From w: Which?"), NeedQuestion, true},
		{"a request of the app's own", with(asking("permission: Run make"), func(t *Thread) { t.AppAskShown = true }), NeedRequest, true},
		{"a finished turn", asking("finished"), NeedDone, false},
		{"an API error at the prompt", asking("error: 529"), NeedFailed, false},
		{"a snooze that ended", asking(ReasonSnoozeEnded), NeedWoke, false},
		{"a budget stop", asking(ReasonBudgetReached), NeedBudget, false},
		{"wakes dropped", asking(ReasonWakeLimit), NeedOther, false},
		{"an old row's plan", asking("plan: Would you like to proceed?"), NeedPermission, true},
		{"an old row's trust dialog", asking("trust: Do you trust the files in this folder?"), NeedPermission, true},
		{"an old row's open turn", asking("waiting for input"), NeedQuestion, true},
		{"an old row's notification", asking("notification: Build done"), NeedOther, false},
		{"working", Thread{Status: StatusBusy, StatusReason: "working"}, NeedNone, false},
		{"idle", Thread{Status: StatusIdle, StatusReason: "at prompt"}, NeedNone, false},
		{"interrupted", Thread{Status: StatusError, StatusReason: ReasonInterrupted}, NeedNone, false},
		// What never counts.
		{"its transcript gone", with(asking("question: Which?"), func(t *Thread) { t.TranscriptMissing = true }), NeedNone, false},
		{"archived", with(asking("finished"), func(t *Thread) { t.ArchivedAt = at }), NeedNone, false},
		{"archived while asking", with(asking("permission: Bash ls"), func(t *Thread) { t.ArchivedAt = at }), NeedNone, false},
		// A snoozed thread counts only while it asks.
		{"snoozed and finished", with(asking("finished"), func(t *Thread) { t.SnoozedUntil = at }), NeedNone, false},
		{"saved and over its budget", with(asking(ReasonBudgetReached), func(t *Thread) { t.SavedAt = at }), NeedNone, false},
		{"snoozed and asking", with(asking("question: Which?"), func(t *Thread) { t.SnoozedUntil = at }), NeedQuestion, true},
		{"saved with a request", with(asking("permission: Run make"), func(t *Thread) { t.SavedAt, t.AppAskShown = at, true }), NeedRequest, true},
	} {
		t.Run(c.name, func(t *testing.T) {
			got := c.thread.Needs()
			if got != c.want || got.Answer() != c.answer {
				t.Errorf("Needs() = %q (answer %v), want %q (answer %v)", got, got.Answer(), c.want, c.answer)
			}
		})
	}
}
