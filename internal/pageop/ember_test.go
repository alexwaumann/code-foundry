package pageop_test

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/pageop"
	"github.com/alexwaumann/code-foundry/internal/store/ember"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

const emberThread = "s-ember"

// fakeEmber is an Ember store that says what the test gave it, and counts the reads that cost.
type fakeEmber struct {
	bus      *bus.Bus
	snap     atomic.Pointer[ember.Snapshot]
	memory   string // the path
	messages []ember.RequestMessage
	records  []ember.Evidence
	compare  project.WorktreeCompare
	sides    project.CompareSides
	reads    atomic.Int32
	now      func() time.Time // the start of 1970 in UTC if nil
}

func (f *fakeEmber) set(s *ember.Snapshot) {
	f.snap.Store(s)
	bus.Publish(f.bus, ember.Changed{Snapshot: s})
}

func (f *fakeEmber) Snapshot() *ember.Snapshot { return f.snap.Load() }
func (f *fakeEmber) Dir() string               { return "/ember" }
func (f *fakeEmber) Now() time.Time {
	if f.now != nil {
		return f.now()
	}
	return time.Unix(0, 0).UTC()
}
func (f *fakeEmber) MemoryPath() string { return f.memory }
func (f *fakeEmber) RequestHistory(context.Context) (ember.RequestHistory, error) {
	f.reads.Add(1)
	return ember.RequestHistory{Board: f.Snapshot(), Messages: f.messages}, nil
}
func (f *fakeEmber) Recall(_ context.Context, around string) (ember.RecallHistory, error) {
	if around == "none" {
		return ember.RecallHistory{}, ember.ErrNotFound
	}
	return ember.RecallHistory{Entries: f.records, Warning: "one is gone"}, nil
}
func (f *fakeEmber) MemoryEntries() ([]ember.MemoryEntry, error) {
	text, err := os.ReadFile(f.memory)
	return []ember.MemoryEntry{{ID: "m-1", Kind: "project", Text: string(text), Date: "2026-12-01"}}, err
}
func (f *fakeEmber) ListVersions(context.Context, string) ([]ember.Version, error) {
	f.reads.Add(1)
	return []ember.Version{{TaskID: "t-1", Version: 2, UpdatedAtMs: 1500, Title: "One"}}, nil
}
func (f *fakeEmber) GetVersion(context.Context, string, uint32) (project.WorktreeCompare, error) {
	c := f.compare
	c.Files = slices.Clone(c.Files) // each read has its own
	return c, nil
}
func (f *fakeEmber) GetVersionFile(context.Context, string, uint32, string) (project.CompareSides, error) {
	return f.sides, nil
}
func (f *fakeEmber) ListArchives() ([]ember.Archive, error) {
	return []ember.Archive{{ID: "A", AtMs: 2000, Messages: 1}}, nil
}
func (f *fakeEmber) ReadArchive(string, int) (ember.ArchivePage, error) {
	next := 1
	return ember.ArchivePage{Messages: []ember.ArchiveMessage{{AtMs: 1000, User: true, Text: "before"}}, NextOffset: &next}, nil
}

func at(sec int64) time.Time { return time.Unix(sec, 0) }

// emberBoard is a board with a task of a worker that works.
func emberBoard() *ember.Snapshot {
	return &ember.Snapshot{
		ResetID: "r-1",
		Status: ember.Status{Enabled: true, ThreadID: emberThread, Epoch: 2, ContextTokens: 10, EpochContextTokens: 100, Counts: ember.Counts{Doing: 1},
			LastConsolidationUsage: ember.ConsolidationUsage{At: at(5), Calls: 1, InputTokens: 7, CostUSD: 0.5}, ConsolidationUsageTotal: ember.ConsolidationUsage{Calls: 3}},
		Tasks: []ember.Task{{ID: "t-1", Title: "One", State: ember.StateDoing, ThreadID: "s-w", UpdatedAt: at(20), Thread: &ember.TaskThread{
			ID: "s-w", Name: "Worker", State: thread.StateConnected, Status: thread.StatusBusy, LastActivityAt: at(30),
			Report: thread.Report{Status: thread.ReportDone, Summary: "Half", At: at(25)},
			Team:   ember.Team{Working: 1, Total: 1, Members: []ember.TeamMember{{ID: "s-c", Name: "Child", Status: thread.StatusIdle, Depth: 1}}},
		}}},
		Requests:          []ember.Request{{ID: "q-1", Title: "Ask", ItemID: "i-1", TaskIDs: []string{"t-1"}}},
		FollowUps:         []ember.FollowUp{{ID: "f-1", RequestID: "q-1", Title: "Later", State: "scheduled", At: at(900), Revision: 1}},
		FollowUpProposals: []ember.FollowUpProposal{{ID: "p-1", ItemID: "i-2", Changes: []ember.FollowUpChange{{Action: "create", Title: "New", At: at(950)}}}},
		Timers:            []ember.Timer{{ID: "sub-1", NextAt: at(800), Every: 90 * time.Minute, Note: "look"}},
	}
}

func emberDeps(t *testing.T) (pageop.Deps, *fakeEmber) {
	t.Helper()
	d := deps()
	f := &fakeEmber{bus: d.Bus, memory: filepath.Join(t.TempDir(), "MEMORY.md")}
	f.snap.Store(emberBoard())
	if err := os.WriteFile(f.memory, []byte("likes tea"), 0o600); err != nil {
		t.Fatal(err)
	}
	for i, text := range []string{"first TEA", "second", "third tea"} {
		f.messages = append(f.messages, ember.RequestMessage{ItemID: "i-" + string(rune('1'+i)), At: at(int64(10 * (i + 1))), Text: text, RequestID: "q-1"})
	}
	f.records = []ember.Evidence{
		{At: at(20), Kind: "task", Text: "One: tea", TaskID: "t-1", State: "doing", Version: 2},
		{At: at(10), Kind: "reply", Text: "tea it is", ItemID: "i-9"},
	}
	d.Ember = f
	return d, f
}

// Each resource of Ember's, as the user gets it.
func TestEmberReads(t *testing.T) {
	d, _ := emberDeps(t)
	m := manager(t, d)
	for _, tc := range []struct {
		op, args string
		want     []string // in the result, or all of it
	}{
		{"ember.status", `{}`, []string{`"threadId":"s-ember"`, `"dir":"/ember"`, `"resetId":"r-1"`, `"epoch":2`, `"contextTokens":10`, `"doing":1`, `"last":{"lastUsedAt":"1970-01-01T00:00:05Z","calls":1,"inputTokens":7`, `"total":{"calls":3`}},
		{"ember.task.list", `{}`, []string{`{"items":[{"id":"t-1"`, `"state":"doing"`, `"status":"busy"`, `"report":{"status":"done"`, `"descendants":{"items":[{"id":"s-c"`, `"more":false,"total":1`, `"every":"1h30m"`}},
		{"ember.task.list", `{"from":"soon"}`, []string{`invalid: invalid argument: from: use a local date (YYYY-MM-DD)`}},
		{"ember.task.list", `{"from":"2026-10-02","to":"2026-10-01"}`, []string{`to: end date precedes start date`}},
		{"ember.task.list", `{"limit":201}`, []string{`limit is at most 200`}},
		{"ember.task.list", `{"task":["t-1"]}`, []string{`{"items":[{"id":"t-1"`, `"report":{"status":"done","summary":"Half","createdAt":"1970-01-01T00:00:25Z"}`, `"lastActivityAt":"1970-01-01T00:00:30Z"`}},
		{"ember.task.list", `{"task":["t-2"]}`, []string{`not-found: Ember has no task with the id "t-2"`}},
		{"ember.task.list", `{"task":[""]}`, []string{`invalid: invalid argument: expected a task's id`}},
		{"ember.task.list", `{"state":"done"}`, []string{`{"items":[],`}},
		{"ember.task.list", `{"state":"doing"}`, []string{`{"items":[{"id":"t-1"`}},
		{"ember.request.list", `{}`, []string{`{"items":[{"id":"q-1","title":"Ask","itemId":"i-1","taskIds":["t-1"],"followupIds":[],"decisionIds":[]}],"more":false}`}},
		{"ember.request.list", `{"query":"second"}`, []string{`{"items":[{"id":"q-1"`}},
		{"ember.request.list", `{"query":"nothing"}`, []string{`{"items":[],"more":false}`}},
		{"ember.request.list", `{"limit":201}`, []string{`limit is at most 200`}},
		{"ember.request.list", `{"limit":0}`, []string{`invalid: invalid argument: invalid ember.request.list argument "limit": expected at least 1`}},
		{"ember.request.list", `{"limit":-9999999999}`, []string{`invalid: invalid argument: invalid ember.request.list argument "limit": expected at least 1`}},
		{"ember.followup.list", `{}`, []string{`{"zone":"UTC"`, `"state":"scheduled"`, `"at":"1970-01-01T00:15:00Z"`, `"events":[]`, `"proposals":[{"id":"p-1","itemId":"i-2","changes":[{"action":"create","title":"New"`, `"changes":[]`}},
		{"ember.followup.list", `{"zone":"America/Chicago","day":"1969-12-31","moveTo":"1970-01-02"}`, []string{`"zone":"America/Chicago"`, `"at":"1969-12-31T18:15:00-06:00"`, `"changes":[{"action":"move","id":"f-1","revision":1,"at":"1970-01-02T18:15:00-06:00"}]`}},
		{"ember.followup.list", `{"title":"other"}`, []string{`"followUps":[]`}},
		{"ember.followup.list", `{"day":"Monday"}`, []string{`day: use YYYY-MM-DD, today or tomorrow`}},
		{"ember.followup.list", `{"moveTo":"1969-12-01"}`, []string{`moveTo: the new time for f-1 would be in the past`}},
		{"ember.request.messages", `{"query":" tea ","limit":1}`, []string{`"items":[{"itemId":"i-3"`, `"more":true`, `"next":"i-3"`}},
		{"ember.request.messages", `{"query":"tea","limit":1,"after":"i-3"}`, []string{`{"items":[{"itemId":"i-1","createdAt":"1970-01-01T00:00:10Z","text":"first TEA","attachments":[],"requestId":"q-1"}],"more":false}`}},
		{"ember.request.messages", `{"after":"i-7"}`, []string{"changed: ", "start again without after"}},
		{"ember.request.messages", `{"from":"tomorrow"}`, []string{"invalid: ", "from"}},
		{"ember.request.messages", `{"limit":201}`, []string{"limit is at most 200"}},
		{"ember.recall", `{"query":"tea"}`, []string{`{"items":[{"createdAt":"1970-01-01T00:00:20Z","kind":"task"`, `"state":"doing"`, `"more":false`, `"warning":"one is gone"`}},
		{"ember.recall", `{"limit":1}`, []string{`{"items":[{"createdAt":"1970-01-01T00:00:20Z","kind":"task"`, `"more":true,"next":"`}},
		{"ember.recall", `{"after":"bm90IGEgY3Vyc29y"}`, []string{"invalid: ", "after is not a next"}},
		{"ember.recall", `{"around":"none"}`, []string{"not-found: "}},
		{"ember.recall", `{"around":"i-1","query":"tea"}`, []string{"around is in place of a search"}},
		{"ember.memory.list", `{}`, []string{`{"items":[{"id":"m-1","kind":"project","text":"likes tea","date":"2026-12-01"}]}`}},
		{"ember.task.versions", `{"id":"t-1"}`, []string{`{"items":[{"taskId":"t-1","version":2,"updatedAt":"1970-01-01T00:00:01.500Z","title":"One"}]}`}},
		{"ember.archive.list", `{}`, []string{`{"items":[{"id":"A","archivedAt":"1970-01-01T00:00:02Z","messages":1}]}`}},
		{"ember.archive.read", `{"id":"A"}`, []string{`{"items":[{"createdAt":"1970-01-01T00:00:01Z","user":true,"text":"before"}],"more":true,"next":"1.A"}`}},
	} {
		got := told(m.ReadData(t.Context(), plugin.DataCall{Resource: tc.op, Args: tc.args, Thread: emberThread}))
		for _, want := range tc.want {
			if !strings.Contains(got, want) {
				t.Errorf("%s %s: %s\nwant %s", tc.op, tc.args, got, want)
			}
		}
	}
}

// A page or a plugin gets Ember's status and tasks, and none of what the user and Ember say to
// each other, by its own read or by the command of the read's name.
func TestEmberKeepsPagesOut(t *testing.T) {
	d, _ := emberDeps(t)
	m := manager(t, d)
	for op, args := range map[string]string{
		"ember.status": "", "ember.task.list": "",
		"ember.request.list": "", "ember.request.messages": "", "ember.followup.list": "", "ember.recall": "", "ember.memory.list": "",
		"ember.task.versions": `{"id":"t-1"}`, "ember.task.version": `{"id":"t-1","version":2}`, "ember.task.version.file": `{"id":"t-1","version":2,"path":"a"}`,
		"ember.archive.list": "", "ember.archive.read": `{"id":"A"}`,
	} {
		want := op == "ember.status" || op == "ember.task.list"
		if args == "" {
			args = "{}"
		}
		for how, got := range map[string]string{
			"its own read":  told(m.ReadArtifactResource(t.Context(), op, args)),
			"its command's": told(m.ReadData(t.Context(), plugin.DataCall{Resource: op, Args: args, By: command.Asker{Outside: true}})),
		} {
			if (got[0] == '{') != want {
				t.Errorf("%s by %s: %s", op, how, got)
			}
		}
		if _, err := m.WatchData(t.Context(), plugin.DataCall{Resource: op, Args: args, By: command.Asker{Outside: true}}); (err == nil) != want && op != "ember.task.version.file" && op != "ember.archive.read" {
			t.Errorf("%s watched by a page: %v", op, err)
		}
	}
}

// At the command line another thread's agent gets no more than Ember's status and tasks, as from
// the ember commands, and nobody but the user what was said before a reset.
func TestEmberKeepsThreadsOut(t *testing.T) {
	d, f := emberDeps(t)
	m := manager(t, d)
	everyone, hers, users := []string{"", "s-other", emberThread}, []string{"", emberThread}, []string{""}
	for op, want := range map[string][]string{
		"ember.status": everyone, "ember.task.list": everyone,
		"ember.request.list": hers, "ember.request.messages": hers, "ember.followup.list": hers, "ember.recall": hers, "ember.memory.list": hers,
		"ember.task.versions": hers, "ember.task.version": hers, "ember.task.version.file": hers,
		"ember.archive.list": users, "ember.archive.read": users,
	} {
		args := map[string]string{
			"ember.task.versions": `{"id":"t-1"}`, "ember.task.version": `{"id":"t-1","version":2}`,
			"ember.task.version.file": `{"id":"t-1","version":2,"path":"a"}`, "ember.archive.read": `{"id":"A"}`,
		}[op]
		var got []string
		for _, id := range everyone {
			if told(m.ReadData(t.Context(), plugin.DataCall{Resource: op, Args: args, Thread: emberThread, By: command.Asker{Thread: id}}))[0] == '{' {
				got = append(got, id)
			}
		}
		if !reflect.DeepEqual(got, want) {
			t.Errorf("%s is for %q, want %q", op, got, want)
		}
	}
	for _, by := range []command.Asker{{Thread: "s-other"}, {Agent: true, Thread: "s-other"}, {Agent: true}} {
		if _, err := m.WatchData(t.Context(), plugin.DataCall{Resource: "ember.request.list", Thread: emberThread, By: by}); err == nil {
			t.Errorf("%+v may watch what it may not read", by)
		}
	}
	// An agent of no thread is not Ember before Ember has a thread either.
	none := *f.snap.Load()
	none.Status.ThreadID = ""
	f.snap.Store(&none)
	if got := m.ReadData(t.Context(), plugin.DataCall{Resource: "ember.memory.list", By: command.Asker{Agent: true}}); got.Err == nil {
		t.Error("an agent of no thread reads Ember's memory")
	}
}

type threadService struct {
	pageop.ThreadReads
	worktree string
}

func (s threadService) Get(_ context.Context, id string, withDetail bool) (*v1.Thread, error) {
	if s.worktree == "" {
		return nil, connect.NewError(connect.CodeNotFound, errors.New("gone"))
	}
	return &v1.Thread{Id: id, WorktreePath: s.worktree}, nil
}

// A saved result gives nothing of the files that file.read refuses, whether its worker is there
// to say where they were or not.
func TestEmberVersionFilesRefused(t *testing.T) {
	p := newFilePages(t)
	d, f := emberDeps(t)
	d.Files = p.d.Files
	f.compare = project.WorktreeCompare{TotalFiles: 3, TotalAdded: 6, Files: []project.CompareChange{
		{Path: ".ssh/id", Status: "A", Added: 1}, {Path: "a.txt", Status: "M", Added: 2}, {Path: "b.txt", OldPath: ".ssh/old", Status: "R", Added: 3},
	}}
	f.sides = project.CompareSides{Old: project.FileVersion{Present: true, Contents: []byte("old")}, New: project.FileVersion{Present: true, Contents: []byte("new")}}
	for worker, dir := range map[string]string{"there": p.home, "gone": ""} {
		d.Thread = threadService{worktree: dir}
		m := manager(t, d)
		read := func(op, args string) string {
			return told(m.ReadData(t.Context(), plugin.DataCall{Resource: op, Args: args, Thread: emberThread}))
		}
		list := read("ember.task.version", `{"id":"t-1","version":2}`)
		if strings.Contains(list, ".ssh") || !strings.Contains(list, `"path":"a.txt"`) || !strings.Contains(list, `"refusedFiles":2`) {
			t.Errorf("worker %s: %s", worker, list)
		}
		for path, want := range map[string]string{".ssh/id": "invalid: ", "b.txt": "invalid: ", "a.txt": `"text":"new"`} {
			got := read("ember.task.version.file", `{"id":"t-1","version":2,"path":"`+path+`"}`)
			if !strings.Contains(got, want) {
				t.Errorf("worker %s: %s: %s, want %s", worker, path, got, want)
			}
		}
	}
}

// watchOf follows a resource in a synctest bubble.
type watchOf struct {
	t  *testing.T
	ch <-chan plugin.ResourceSnapshot
}

func watches(t *testing.T, m *plugin.Manager, op, args string) watchOf {
	t.Helper()
	ch, err := m.WatchData(t.Context(), plugin.DataCall{Resource: op, Args: args})
	if err != nil {
		t.Fatal(err)
	}
	return watchOf{t, ch}
}

// next is what the page has heard when nothing moves any more, "" for nothing.
func (w watchOf) next() string {
	synctest.Wait()
	select {
	case res := <-w.ch:
		return told(res)
	default:
		return ""
	}
}

func (w watchOf) want(when, value string) {
	w.t.Helper()
	if got := w.next(); value == "" && got != "" || !strings.Contains(got, value) {
		w.t.Errorf("%s: the page got %q, want %q", when, got, value)
	}
}

// Ember's watches tell of what changed without any window, a burst as one value, and the chat is
// not gone through for what is no message.
func TestEmberWatches(t *testing.T) {
	d, f := emberDeps(t)
	synctest.Test(t, func(t *testing.T) {
		d.Bus = bus.New()
		f.bus = d.Bus
		m := manager(t, d)
		board, task, list := watches(t, m, "ember.task.list", `{}`), watches(t, m, "ember.task.list", `{"task":["t-1"]}`), watches(t, m, "ember.request.list", `{}`)
		messages, versions, memories := watches(t, m, "ember.request.messages", `{}`), watches(t, m, "ember.task.versions", `{"id":"t-1"}`), watches(t, m, "ember.memory.list", `{}`)
		for _, w := range []watchOf{board, task, list, messages, versions, memories} {
			w.want("at first", "{")
		}
		if n := f.reads.Load(); n != 2 {
			t.Fatalf("%d reads of the chat and the results at first", n)
		}

		change := func(of func(*ember.Snapshot)) {
			s := emberBoard()
			of(s)
			f.set(s)
		}
		for i := range 50 { // its worker works
			change(func(s *ember.Snapshot) { s.Tasks[0].Thread.StatusReason = "step " + string(rune('A'+i%26)) })
			if i == 0 {
				board.want("the first of a burst", "step A")
			}
		}
		board.want("in a burst", "")
		time.Sleep(100 * time.Millisecond)
		board.want("the last of a burst", "step X")
		time.Sleep(time.Second)
		board.want("after the burst", "")
		task.want("the burst", "step X")
		list.want("the burst", "")
		if n := f.reads.Load(); n != 2 {
			t.Errorf("%d reads of the chat and the results, want none more", n-2)
		}

		f.messages = append(f.messages, ember.RequestMessage{ItemID: "i-4", At: at(40), Text: "fourth"})
		bus.Publish[thread.ThreadEvent](d.Bus, thread.ItemAppended{ThreadID: "s-other", Item: thread.Item{Kind: thread.KindUserMessage}})
		bus.Publish[thread.ThreadEvent](d.Bus, thread.ItemAppended{ThreadID: emberThread, Item: thread.Item{Kind: thread.KindAssistantText}})
		messages.want("what is no message to Ember", "")
		bus.Publish[thread.ThreadEvent](d.Bus, thread.ItemAppended{ThreadID: emberThread, Item: thread.Item{Kind: thread.KindUserMessage}})
		messages.want("a message", "fourth")

		time.Sleep(time.Second)
		change(func(s *ember.Snapshot) { s.Requests[0].Title = "Asked again" })
		list.want("a request", "Asked again")
		change(func(s *ember.Snapshot) { s.Tasks[0].UpdatedAt = at(99) })
		before := f.reads.Load()
		time.Sleep(time.Second)
		synctest.Wait()
		if f.reads.Load() != before+1 && f.reads.Load() != before {
			t.Errorf("%d reads for one saved result", f.reads.Load()-before)
		}

		if err := os.WriteFile(f.memory, []byte("likes milk"), 0o600); err != nil {
			t.Fatal(err)
		}
		bus.Publish(d.Bus, ember.MemoryChanged{})
		memories.want("Ember wrote the file", "likes milk") // at once: the clock stands still
		if err := os.WriteFile(f.memory, []byte("likes coffee now"), 0o600); err != nil {
			t.Fatal(err)
		}
		time.Sleep(2 * time.Second)
		memories.want("the file was edited", "likes coffee now")
	})
}

// A watch of today's follow-ups, or of a move, reads again when the clock changes what it is: at
// the start of the next day of its zone, and at a move's new time, which the board sets.
func TestEmberFollowUpWatchesFollowTheClock(t *testing.T) {
	d, f := emberDeps(t)
	chicago, err := time.LoadLocation("America/Chicago")
	if err != nil {
		t.Fatal(err)
	}
	synctest.Test(t, func(t *testing.T) {
		d.Bus = bus.New()
		f.bus = d.Bus
		f.now = func() time.Time { return time.Now().In(chicago) }
		// The bubble starts at midnight in UTC: 18:00 on the 31st in Chicago.
		eve := func(h int) time.Time { return time.Date(1999, 12, 31, h, 0, 0, 0, chicago) }
		board := func(first time.Time) *ember.Snapshot {
			s := emberBoard()
			s.FollowUps = []ember.FollowUp{
				{ID: "f-1", RequestID: "q-1", Title: "Tonight", State: "scheduled", At: first, Revision: 1},
				{ID: "f-2", RequestID: "q-1", Title: "Morning", State: "scheduled", At: time.Date(2000, 1, 1, 9, 0, 0, 0, chicago), Revision: 1},
			}
			return s
		}
		f.snap.Store(board(eve(21)))
		m := manager(t, d)
		today := watches(t, m, "ember.followup.list", `{"day":"today"}`)
		move := watches(t, m, "ember.followup.list", `{"id":"f-1","moveTo":"1999-12-31"}`)
		all := watches(t, m, "ember.followup.list", `{}`)
		today.want("at first", `"title":"Tonight"`)
		move.want("at first", `"changes":[{"action":"move","id":"f-1","revision":1,"at":"1999-12-31T21:00:00-06:00"}]`)
		all.want("at first", `"title":"Morning"`)

		f.set(board(eve(20))) // sooner: the move's time is sooner too
		today.want("the board", `"at":"1999-12-31T20:00:00-06:00"`)
		move.want("the board", `"at":"1999-12-31T20:00:00-06:00"`)
		all.want("the board", `"at":"1999-12-31T20:00:00-06:00"`)

		time.Sleep(2*time.Hour - time.Second)
		move.want("before the move's time", "")
		time.Sleep(time.Second)
		move.want("at the move's time", "invalid: moveTo: the new time for f-1 would be in the past")
		today.want("before midnight", "")

		time.Sleep(4*time.Hour - time.Second)
		today.want("before midnight", "")
		time.Sleep(time.Second)
		today.want("at midnight in Chicago", `"title":"Morning"`)
		if got := today.next(); got != "" {
			t.Errorf("after midnight: %s", got)
		}
		time.Sleep(24 * time.Hour)
		today.want("the next midnight", `"followUps":[]`)
		all.want("a day later", "")
		move.want("a day later", "")
	})
}
