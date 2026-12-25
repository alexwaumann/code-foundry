package pageop_test

import (
	"context"
	"strings"
	"testing"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/pageop"
	"github.com/alexwaumann/code-foundry/internal/store/notification"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// bothFound is a search that finds Ember's chat and another thread, by name and by a message.
type bothFound struct{ pageop.ThreadReads }

func (bothFound) Search(context.Context, *connect.Request[v1.SearchThreadsRequest]) (*connect.Response[v1.SearchThreadsResponse], error) {
	return connect.NewResponse(&v1.SearchThreadsResponse{
		TotalNames: 2, Threads: []*v1.SearchThreadName{{ThreadId: emberThread, Name: "Ember"}, {ThreadId: "s-1", Name: "Work"}},
		TotalThreads: 2, TotalHits: 5, Groups: []*v1.SearchThreadGroup{
			{ThreadId: emberThread, TotalHits: 3, Hits: []*v1.SearchHit{{ItemId: "e-1"}}},
			{ThreadId: "s-1", TotalHits: 2, Hits: []*v1.SearchHit{{ItemId: "i-1"}}},
		},
	}), nil
}

// What the user and Ember say to each other is read by them alone: another thread's agent, a
// page and a plugin get neither its transcript nor what a search finds in it. Other threads
// they read as before.
func TestEmberChatKept(t *testing.T) {
	d := threadDeps()
	d.store.Put(thread.Thread{ID: emberThread, Kind: thread.KindResident, ResidentName: "ember"})
	d.store.Put(thread.Thread{ID: "s-1"})
	d.store.PutItems(emberThread, thread.Item{ID: "e-1", Kind: thread.KindUserMessage, Text: "my plans"})
	d.store.PutItems("s-1", thread.Item{ID: "i-1", Kind: thread.KindUserMessage, Text: "work"})
	d.Thread = bothFound{d.Thread}
	m := manager(t, d.Deps)

	user, ember, other, outside := command.Asker{}, command.Asker{Agent: true, Thread: emberThread}, command.Asker{Agent: true, Thread: "s-1"}, command.Asker{Outside: true}
	for _, tc := range []struct {
		op, args string
		by       command.Asker
		read     bool
	}{
		{"thread.read", `{"thread":"` + emberThread + `"}`, user, true},
		{"thread.read", `{"thread":"` + emberThread + `"}`, ember, true},
		{"thread.read", `{"thread":"` + emberThread + `"}`, other, false},
		{"thread.read", `{"thread":"` + emberThread + `"}`, outside, false},
		{"thread.read", `{"thread":"s-1"}`, other, true},
		{"thread.read", `{"thread":"s-1"}`, outside, true},
		{"thread.read", `{"thread":"` + emberThread + `","item":"e-1"}`, ember, true},
		{"thread.read", `{"thread":"` + emberThread + `","item":"e-1"}`, other, false},
		{"thread.read", `{"thread":"` + emberThread + `","item":"e-1"}`, outside, false},
		{"thread.read", `{"thread":"` + emberThread + `","kinds":["user-message"]}`, other, false},
	} {
		got := told(m.ReadData(t.Context(), plugin.DataCall{Resource: tc.op, Args: tc.args, By: tc.by}))
		if (got[0] == '{') != tc.read {
			t.Errorf("%s %s by %+v: %s", tc.op, tc.args, tc.by, got)
		}
		if tc.by == outside {
			if page := told(m.ReadArtifactResource(t.Context(), tc.op, tc.args)); (page[0] == '{') != tc.read {
				t.Errorf("%s %s by a page: %s", tc.op, tc.args, page)
			}
		}
	}

	for _, tc := range []struct {
		by                     command.Asker
		names, groups, hits    int
		firstName, firstThread string
	}{
		{user, 2, 2, 5, emberThread, emberThread},
		{ember, 2, 2, 5, emberThread, emberThread},
		{other, 1, 1, 2, "s-1", "s-1"},
		{outside, 1, 1, 2, "s-1", "s-1"},
	} {
		r := value[pageapi.ThreadSearchResult](t, m.ReadData(t.Context(), plugin.DataCall{Resource: "thread.search", Args: `{"query":"plans"}`, By: tc.by}))
		if len(r.Threads.Items) != tc.names || int(r.Threads.Total) != tc.names || len(r.Groups.Items) != tc.groups || int(r.Groups.Total) != tc.groups || int(r.Groups.HitCount) != tc.hits ||
			r.Threads.Items[0].ThreadID != tc.firstName || r.Groups.Items[0].ThreadID != tc.firstThread {
			t.Errorf("search by %+v: %+v", tc.by, r)
		}
	}
}

// emberBell has what Ember asked the user to look at, and a pull request's notification that
// names its thread.
type emberBell struct{}

func (emberBell) List(bool) (*v1.NotificationSnapshot, []*v1.Notification) {
	info, shown := v1.NotificationLevel_NOTIFICATION_LEVEL_INFO, v1.NotificationStatus_NOTIFICATION_STATUS_SHOWN
	return &v1.NotificationSnapshot{Notifications: []*v1.Notification{
		{Id: "n1", Source: notification.SourceCommand, Key: notification.LookKey(emberThread), ThreadId: emberThread, Title: "secret plan", Body: "secret detail", Level: info, Status: shown},
		{Id: "n2", Source: "github", Key: "pr", ThreadId: emberThread, Title: "Review requested", Level: info, Status: shown},
	}}, nil
}

// Ember's name and status are everyone's, its words its and the user's: thread.list leaves out
// what it asks, what its tool works on, its report and its pending requests for another thread,
// a page and a plugin, which get neither its subagents nor an attachment of its chat.
func TestEmberWordsKept(t *testing.T) {
	d := threadDeps()
	d.store.Put(thread.Thread{ID: emberThread, Name: "Ember", Kind: thread.KindResident, ResidentName: "ember",
		State: thread.StateConnected, Status: thread.StatusNeedsAttention, StatusReason: "question: secret question?", BusyTool: "Bash secret push",
		Report: thread.Report{Status: thread.ReportProgress, Summary: "secret progress"}})
	d.store.Put(thread.Thread{ID: "s-1", Name: "Work", Status: thread.StatusNeedsAttention, StatusReason: "question: open question?"})
	d.store.PutItems(emberThread, thread.Item{ID: "e-1", Kind: thread.KindUserMessage, Text: "look", Attachments: []string{"/attachments/0123abcd.png"}},
		thread.Item{ID: "e-2", Kind: thread.KindPermission, Request: &thread.Request{RequestID: "r-1", ToolName: "Bash", Title: "secret push", State: thread.RequestPending}})
	d.Notification = emberBell{}
	m := manager(t, d.Deps)

	user, ember, other, outside := command.Asker{}, command.Asker{Agent: true, Thread: emberThread}, command.Asker{Agent: true, Thread: "s-1"}, command.Asker{Outside: true}
	for _, tc := range []struct {
		by    command.Asker
		reads bool
	}{{user, true}, {ember, true}, {other, false}, {outside, false}} {
		read := func(op, args string) string {
			return told(m.ReadData(t.Context(), plugin.DataCall{Resource: op, Args: args, By: tc.by}))
		}
		for _, got := range []string{read("thread.list", `{"thread":["`+emberThread+`"]}`), read("thread.list", `{"resident":"include"}`)} {
			if !strings.Contains(got, `"name":"Ember"`) || !strings.Contains(got, `"statusReason":"question`) || strings.Contains(got, "secret") == !tc.reads {
				t.Errorf("by %+v: %s", tc.by, got)
			}
		}
		for _, got := range []string{read("notification.list", `{}`), read("notification.list", `{"notification":"n1"}`)} {
			if !strings.Contains(got, `"id":"n1"`) || strings.Contains(got, "secret") == !tc.reads {
				t.Errorf("by %+v: the bell %s", tc.by, got)
			}
		}
		if got := read("notification.list", `{}`); !strings.Contains(got, "Review requested") {
			t.Errorf("by %+v: the bell %s", tc.by, got)
		}
		if got := read("thread.list", `{"resident":"include"}`); !strings.Contains(got, "open question?") {
			t.Errorf("by %+v: the other thread's %s", tc.by, got)
		}
		for _, op := range []struct{ name, args string }{
			{"thread.agents", `{"thread":"` + emberThread + `"}`},
			{"file.read", `{"path":"/attachments/0123abcd.png"}`},
		} {
			if got := read(op.name, op.args); strings.Contains(got, "Ember's chat") == tc.reads {
				t.Errorf("%s by %+v: %s", op.name, tc.by, got)
			}
		}
	}
}
