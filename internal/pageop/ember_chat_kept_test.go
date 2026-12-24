package pageop_test

import (
	"context"
	"testing"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/pageop"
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
		{"thread.transcript", `{"id":"` + emberThread + `"}`, user, true},
		{"thread.transcript", `{"id":"` + emberThread + `"}`, ember, true},
		{"thread.transcript", `{"id":"` + emberThread + `"}`, other, false},
		{"thread.transcript", `{"id":"` + emberThread + `"}`, outside, false},
		{"thread.transcript", `{"id":"s-1"}`, other, true},
		{"thread.transcript", `{"id":"s-1"}`, outside, true},
		{"thread.item", `{"id":"` + emberThread + `","item":"e-1"}`, ember, true},
		{"thread.item", `{"id":"` + emberThread + `","item":"e-1"}`, other, false},
		{"thread.item", `{"id":"` + emberThread + `","item":"e-1"}`, outside, false},
		{"thread.prompts", `{"id":"` + emberThread + `"}`, other, false},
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
