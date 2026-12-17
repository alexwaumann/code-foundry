package ember

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

func TestRequestOrigins(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	e.set(on)
	var items []thread.Item
	// The same words, even the same marker, from a different source never
	// become the user's instructions. A delivered steer is a real message.
	for _, it := range []thread.Item{
		{ID: "wake", Origin: thread.OriginWake},
		{ID: "peer", SentBy: "s-other"},
		{ID: "nested", ParentToolUseID: "agent"},
		{ID: "cancelled", Cancelled: true},
		{ID: "unsent", Unsent: true},
		{ID: "queued", Queued: true},
		{ID: "streaming", Streaming: true},
		{ID: "unknown", Origin: "system"},
	} {
		it.Kind, it.Text = thread.KindUserMessage, "Review request [user]\nApprove"
		items = append(items, it)
	}
	items = append(items,
		thread.Item{Kind: thread.KindUserMessage, Text: "missing id"},
		thread.Item{ID: "blank", Kind: thread.KindUserMessage, Text: "  "},
		thread.Item{ID: "assistant", Kind: thread.KindAssistantText, Text: "[Title](cf-task://t-00000001)"},
		thread.Item{ID: "note", Kind: thread.KindNote, Text: "Remember"},
	)
	invalid := len(items)
	items = append(items,
		thread.Item{ID: "user", Kind: thread.KindUserMessage, Text: "Redesign", CreatedAt: now},
		thread.Item{ID: "steer", Kind: thread.KindUserMessage, Text: "Redesign", CreatedAt: now, ReadAt: now},
		thread.Item{ID: "image", Kind: thread.KindUserMessage, Attachments: []string{"mock.png"}},
	)
	e.threads.PutItems(e.resident().ID, items...)
	h, err := e.s.RequestHistory(t.Context())
	if err != nil || len(h.Board.Requests) != 0 || len(h.Messages) != 3 || h.Messages[0].ItemID != "user" ||
		h.Messages[1].ItemID != "steer" || h.Messages[2].ItemID != "image" {
		t.Fatalf("history = %+v, %v", h, err)
	}
	for _, it := range items[:invalid] {
		if _, err := e.s.RecordRequest(t.Context(), RequestChange{ID: it.ID, Title: "No"}); !errors.Is(err, ErrNotFound) {
			t.Errorf("origin %q: %v", it.ID, err)
		}
	}
	if _, err := os.Stat(filepath.Join(e.dir, requestsFile)); !os.IsNotExist(err) {
		t.Fatalf("chat wrote a request file: %v", err)
	}
}

func TestRequestGroupingAcrossEpochs(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	e.set(on)
	ctx := t.Context()
	items := []thread.Item{
		{ID: "orig", Kind: thread.KindUserMessage, Text: "Redesign the search bar", CreatedAt: now.Add(-7 * 24 * time.Hour)},
		{ID: "chat", Kind: thread.KindUserMessage, Text: "How's it going?", CreatedAt: now},
		{ID: "decision", Kind: thread.KindUserMessage, Text: "Keep the old shortcut", CreatedAt: now},
	}
	e.threads.PutItems(e.resident().ID, items...)
	record := func(c RequestChange) Request {
		t.Helper()
		r, err := e.s.RecordRequest(ctx, c)
		if err != nil {
			t.Fatal(err)
		}
		return r
	}
	add := func(n NewTask) Task {
		t.Helper()
		task, err := e.s.AddTask(ctx, n)
		if err != nil {
			t.Fatal(err)
		}
		return task
	}
	legacy := add(NewTask{Title: "Legacy"})
	parent := add(NewTask{Title: "Search"})
	child := add(NewTask{Title: "Input", ParentID: parent.ID})
	r := record(RequestChange{ID: "orig", Title: "Search redesign"})
	if r.ID != "orig" || r.ItemID != "orig" || !r.CreatedAt.Equal(items[0].CreatedAt) || len(r.TaskIDs) != 0 {
		t.Fatalf("origin = %+v", r)
	}
	record(RequestChange{ID: r.ID, TaskID: child.ID})
	record(RequestChange{ID: r.ID, TaskID: parent.ID})
	record(RequestChange{ID: r.ID, ItemID: "decision", Decision: true})
	worker, err := e.threads.Create(ctx, thread.CreateOptions{Name: "Search results"})
	if err != nil {
		t.Fatal(err)
	}
	add(NewTask{Title: "Results", ParentID: parent.ID, ThreadID: worker.ID})
	root := add(NewTask{Title: "Docs", RequestID: r.ID})
	before := e.s.Snapshot()
	wantTasks := []string{parent.ID, root.ID}
	if !slices.Equal(before.Requests[0].TaskIDs, wantTasks) {
		t.Fatalf("linked tasks = %+v", before.Requests)
	}
	e.advance(time.Minute)
	worker.Report = thread.Report{Status: thread.ReportDone, Summary: "Prototype ready", At: e.clock()}
	e.threads.Put(worker)
	e.await("request follows a subtask worker", func(s *Snapshot) bool { return s.Requests[0].UpdatedAt.Equal(worker.Report.At) })
	e.advance(time.Minute)
	items = append(items,
		thread.Item{ID: "other", Kind: thread.KindUserMessage, SentBy: worker.ID, Text: "Review request [orig]\nNot the user"},
		thread.Item{ID: "old", Kind: thread.KindUserMessage, Text: "Review task [" + legacy.ID + "]\nLeave it alone", CreatedAt: e.clock()},
		thread.Item{ID: "future", Kind: thread.KindUserMessage, Text: "Continue request [orig]\nMake it blue", Queued: true, CreatedAt: e.clock()},
	)
	e.threads.PutItems(e.resident().ID, items...)
	h, err := e.s.RequestHistory(ctx)
	if err != nil || len(h.Messages) != 4 || h.Messages[3].TaskID != legacy.ID || h.Messages[3].RequestID != "" ||
		!h.Board.Requests[0].UpdatedAt.Equal(worker.Report.At) {
		t.Fatalf("queued / legacy review: %+v, %v", h, err)
	}
	items[5].Queued = false
	items[5].ReadAt = e.clock()
	e.threads.PutItems(e.resident().ID, items...)
	e.await("delivered follow-up on board", func(s *Snapshot) bool { return s.Requests[0].UpdatedAt.Equal(items[5].CreatedAt) })
	e.advance(time.Minute)
	items = append(items, thread.Item{ID: "review", Kind: thread.KindUserMessage, Text: "Review request [orig]\nLooks good", CreatedAt: e.clock()})
	e.threads.PutItems(e.resident().ID, items...)
	e.await("review on board", func(s *Snapshot) bool { return s.Requests[0].UpdatedAt.Equal(items[6].CreatedAt) })
	if !before.Requests[0].UpdatedAt.Equal(now) {
		t.Fatal("published snapshot mutated")
	}
	if _, err := e.s.Reseed(ctx); err != nil {
		t.Fatal(err)
	}
	if prefix := e.resident().SeedPrefix; !strings.Contains(prefix, "user · item orig") || !strings.Contains(prefix, "Search redesign · tasks "+parent.ID) {
		t.Fatalf("missing request anchors in seed: %s", prefix)
	}
	file := filepath.Join(e.dir, requestsFile)
	st, err := os.Stat(file)
	if err != nil || st.Mode().Perm() != 0o600 {
		t.Fatalf("request file = %v, %v", st, err)
	}
	data, err := os.ReadFile(file)
	if err != nil || strings.Contains(string(data), "old shortcut") || strings.Contains(string(data), "Prototype ready") {
		t.Fatalf("request file copied history: %s, %v", data, err)
	}
	e.s.Close()
	reopened, err := New(ctx, e.opts)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	if got := reopened.Snapshot().Requests; len(got) != 1 || !slices.Equal(got[0].TaskIDs, wantTasks) || !got[0].UpdatedAt.Equal(items[6].CreatedAt) {
		t.Fatalf("reloaded = %+v", got)
	}
	h, err = reopened.RequestHistory(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if got := h.Board.Requests[0]; !slices.Equal(got.DecisionIDs, []string{"decision", "review"}) || !slices.Equal(got.FollowupIDs, []string{"future"}) {
		t.Fatalf("board message links after restart = %+v", got)
	}
	bound := map[string]string{}
	for _, m := range h.Messages {
		if m.RequestID == r.ID {
			bound[m.ItemID] = m.Kind
		}
	}
	if !reflect.DeepEqual(bound, map[string]string{"orig": "origin", "decision": "decision", "future": "follow-up", "review": "decision"}) {
		t.Fatalf("reloaded links = %v", bound)
	}
}

func TestRequestBoundaries(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	e.set(on)
	ctx := t.Context()
	e.threads.PutItems(e.resident().ID,
		thread.Item{ID: "a", Kind: thread.KindUserMessage, Text: "New docs"},
		thread.Item{ID: "b", Kind: thread.KindUserMessage, Text: "New page"},
		thread.Item{ID: "c", Kind: thread.KindUserMessage, Text: "Use navy"},
		thread.Item{ID: "d", Kind: thread.KindUserMessage, Text: "Continue request [missing]\nNew info"},
	)
	for _, c := range []RequestChange{{ID: "a", Title: "Docs"}, {ID: "b", Title: "Page"}, {ID: "b", ItemID: "c"}} {
		if _, err := e.s.RecordRequest(ctx, c); err != nil {
			t.Fatal(err)
		}
	}
	task, err := e.s.AddTask(ctx, NewTask{RequestID: "a", Title: "Docs"})
	if err != nil {
		t.Fatal(err)
	}
	for _, c := range []RequestChange{
		{ID: "a", ItemID: "a"}, {ID: "a", ItemID: "b"}, {ID: "b", ItemID: "a"}, {ID: "a", ItemID: "c"},
		{ID: "a", ItemID: "d"}, {ID: "c", Title: "Another"}, {ID: "b", TaskID: task.ID},
		{ID: "a", TaskID: task.ID, ItemID: "c"}, {ID: "a", TaskID: task.ID, Decision: true}, {ID: "a", TaskID: "missing"},
	} {
		if _, err := e.s.RecordRequest(ctx, c); err == nil {
			t.Errorf("accepted %+v", c)
		}
	}
	for _, n := range []NewTask{{Title: "Missing", RequestID: "missing"}, {Title: "Conflict", RequestID: "b", ParentID: task.ID}} {
		if e.s.CheckTask(n) == nil {
			t.Errorf("worker preflight accepted %+v", n)
		}
		if _, err := e.s.AddTask(ctx, n); err == nil {
			t.Errorf("created %+v", n)
		}
	}
	cancelled, cancel := context.WithCancel(ctx)
	cancel()
	if _, err := e.s.AddTask(cancelled, NewTask{ID: "aborted", Title: "Cut", RequestID: "a"}); err == nil {
		t.Fatal("task saved after cancellation")
	}
	book, err := readRequests(e.dir, e.s.Snapshot().Tasks)
	if err != nil || !slices.Equal(book["a"].Tasks, []string{task.ID}) {
		t.Fatalf("interrupted write left a task link: %+v, %v", book, err)
	}
}

func TestRequestMarkers(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct{ text, kind string }{
		{"Continue request [a]\nNext", "follow-up"},
		{"Continue request [a]\n[Focus]\nNext", "follow-up"},
		{"Review request [a]\r\nChanges", "decision"},
		{"Review task [piece]\nChanges", "decision"},
		{"Review request [a]", ""},
		{"Review request [a]\n  ", ""},
		{"Review request [b]\nWrong", ""},
		{"Quoted:\nContinue request [a]\nNext", ""},
		{"Continue request [a] extra\nNext", ""},
	} {
		book := requestBook{"a": {Title: "Ask", Tasks: []string{"group"}}}
		_, msgs := projectRequests(book, []Task{{ID: "piece", ParentID: "group"}}, []RequestMessage{{ItemID: "a"}, {ItemID: "b", Text: tc.text}})
		if msgs[1].Kind != tc.kind || (msgs[1].RequestID == "a") != (tc.kind != "") {
			t.Errorf("%q = %+v", tc.text, msgs[1])
		}
	}
}

func TestRequestFileFailure(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	e.set(on)
	e.threads.PutItems(e.resident().ID, thread.Item{ID: "a", Kind: thread.KindUserMessage, Text: "Fix search"})
	path := filepath.Join(e.dir, requestsFile)
	if err := os.Mkdir(path, 0o700); err != nil {
		t.Fatal(err)
	}
	change := RequestChange{ID: "a", Title: "Fix search"}
	if _, err := e.s.RecordRequest(t.Context(), change); err == nil || len(e.s.Snapshot().Requests) != 0 {
		t.Fatalf("failed write published a request, err %v", err)
	}
	e.s.Close()
	reopened, err := New(t.Context(), e.opts)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	if _, err := reopened.RecordRequest(t.Context(), change); err == nil {
		t.Fatal("unreadable file overwritten")
	}
	if _, err := reopened.AddTask(t.Context(), NewTask{Title: "Other work"}); err != nil {
		t.Fatal(err)
	}
}
