package api

import (
	"strings"
	"testing"

	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/proto"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
)

// A thread watching the events gets Ember's record and pending requests without their words,
// and every other thread's as they are; the event that the other streams share stays whole.
func TestWithheldEvent(t *testing.T) {
	secret := func(id string) *v1.Thread {
		return &v1.Thread{Id: id, Name: "Ember", StatusReason: "question: secret question?", BusyTool: "Bash secret push",
			ReportStatus: v1.ThreadReportStatus_THREAD_REPORT_STATUS_PROGRESS, ReportSummary: "secret progress", ReportData: `{"secret":1}`,
			Pending:          &v1.ThreadPendingDetail{Question: "secret question?"},
			AgentRuns:        []*v1.AgentRun{{Id: "a1", Description: "secret research"}},
			BackgroundShells: []*v1.BackgroundShell{{TaskId: "b1", Description: "secret watch", Command: "tail -f secret.log"}}}
	}
	pending := func(id string) *v1.ThreadPending {
		return &v1.ThreadPending{ThreadId: id, Pending: []*v1.ThreadPendingRequest{{RequestId: "r1", ToolName: "Bash", Summary: "secret command"}}}
	}
	for _, tc := range []struct {
		name string
		ev   *v1.Event
		kept bool
	}{
		{"Ember's record", &v1.Event{Event: &v1.Event_ThreadList{ThreadList: &v1.ThreadListEvent{Event: &v1.ThreadListEvent_Updated{Updated: secret("s-ember")}}}}, true},
		{"another's record", &v1.Event{Event: &v1.Event_ThreadList{ThreadList: &v1.ThreadListEvent{Event: &v1.ThreadListEvent_Updated{Updated: secret("s-work")}}}}, false},
		{"the list", &v1.Event{Event: &v1.Event_ThreadList{ThreadList: &v1.ThreadListEvent{Event: &v1.ThreadListEvent_Snapshot{Snapshot: &v1.ThreadListSnapshot{Threads: []*v1.Thread{{Id: "s-work"}, secret("s-ember")}}}}}}, true},
		{"Ember's requests", &v1.Event{Event: &v1.Event_Thread{Thread: &v1.ThreadEvent{Event: &v1.ThreadEvent_Pending{Pending: pending("s-ember")}}}}, true},
		{"another's requests", &v1.Event{Event: &v1.Event_Thread{Thread: &v1.ThreadEvent{Event: &v1.ThreadEvent_Pending{Pending: pending("s-work")}}}}, false},
		{"what Ember posted to the bell", &v1.Event{Event: &v1.Event_Notification{Notification: &v1.NotificationEvent{Snapshot: &v1.NotificationSnapshot{Notifications: []*v1.Notification{
			{Id: "n0", Source: "github", ThreadId: "s-ember", Title: "Bash review"}, {Id: "n1", Source: "command", ThreadId: "s-ember", Title: "secret plan", Body: "secret detail"}}}}}}, true},
		{"what another posted", &v1.Event{Event: &v1.Event_Notification{Notification: &v1.NotificationEvent{Snapshot: &v1.NotificationSnapshot{Notifications: []*v1.Notification{
			{Id: "n1", Source: "command", ThreadId: "s-work", Title: "secret Bash"}}}}}}, false},
		{"every thread's requests", &v1.Event{Event: &v1.Event_Thread{Thread: &v1.ThreadEvent{Event: &v1.ThreadEvent_PendingSnapshot{PendingSnapshot: &v1.ThreadPendingSnapshot{Threads: []*v1.ThreadPending{{ThreadId: "s-work"}, pending("s-ember")}}}}}}, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			was := proto.CloneOf(tc.ev)
			got := protojson.Format(withheldEvent(tc.ev, "s-ember"))
			if strings.Contains(got, "secret") == tc.kept {
				t.Errorf("sent %s", got)
			}
			if !strings.Contains(got, "Bash") {
				t.Errorf("the tool's name is gone: %s", got)
			}
			if !proto.Equal(tc.ev, was) {
				t.Errorf("the shared event changed: %s", protojson.Format(tc.ev))
			}
		})
	}
}

// What Ember needs the user for is a kind, as its status is: its record keeps it.
func TestWithheldThreadKeepsItsNeed(t *testing.T) {
	w := withheldThread(&v1.Thread{Id: "s-ember", StatusReason: "question: secret question?", Needs: "question", NeedsAnswer: true})
	if w.GetNeeds() != "question" || !w.GetNeedsAnswer() || w.GetStatusReason() != "question" {
		t.Errorf("withheld = %v", w)
	}
}
