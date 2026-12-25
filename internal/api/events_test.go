package api

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/internal/store/gh/ghtest"
	"github.com/alexwaumann/code-foundry/internal/store/gitops"
	"github.com/alexwaumann/code-foundry/internal/store/gitops/gitopstest"
	"github.com/alexwaumann/code-foundry/internal/store/operation"
	"github.com/alexwaumann/code-foundry/internal/store/operation/operationtest"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/internal/store/settings/settingstest"
	"github.com/alexwaumann/code-foundry/internal/store/terminal"
	"github.com/alexwaumann/code-foundry/internal/store/terminal/terminaltest"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/internal/store/thread/threadtest"
	"github.com/alexwaumann/code-foundry/internal/store/update"
	"github.com/alexwaumann/code-foundry/internal/store/workspace"
	"github.com/alexwaumann/code-foundry/internal/store/workspace/workspacetest"
)

type eventsFixture struct {
	bus     *bus.Bus
	project *projectList
	term    *terminaltest.Fake
	th      *threadtest.Fake
	gh      *ghtest.Store
	journal *operation.Journal
	gitops  *gitopstest.Fake
	set     *settingstest.Fake
	update  *update.Store
	ws      *workspacetest.Fake
	done    chan struct{}
	events  *Events
	client  codefoundryv1connect.EventServiceClient
	// clients is the GUI registry; presence records its changes ("none>foreground+attended").
	clients  *Clients
	presence *changeLog
}

func newEventsFixture(t *testing.T) *eventsFixture {
	t.Helper()
	b := bus.New()
	set, err := settingstest.New(context.Background(), t.TempDir(), b, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = set.Close() })
	// A disabled updater: its snapshot is the status and it never checks.
	upd := update.Start(context.Background(), update.Options{Current: "dev", DisabledReason: "dev build", Bus: b, InitialDelay: time.Hour})
	t.Cleanup(upd.Close)
	journal := operationtest.NewJournal(b)
	f := &eventsFixture{bus: b, project: &projectList{bus: b}, term: terminaltest.New(b), th: threadtest.New(b), gh: ghtest.New(b), journal: journal, gitops: gitopstest.New(journal), set: set, update: upd, ws: workspacetest.New(b), done: make(chan struct{})}
	f.presence = &changeLog{}
	f.clients = NewClients(nil)
	f.clients.Tracker().Subscribe(f.presence.record)
	f.events = NewEvents(EventsDeps{Bus: b, Project: f.project, Terminal: f.term, Thread: f.th, Gh: f.gh, Operations: f.journal, Settings: f.set, Update: f.update, Workspace: f.ws, Done: f.done, Clients: f.clients})
	route := f.events.Route()
	mux := http.NewServeMux()
	mux.Handle(route.Path, route.Handler)
	// HTTP/2 like the project drop test: flow-control windows bound how much the handler
	// can write ahead of a client that is not reading.
	srv := httptest.NewUnstartedServer(mux)
	srv.EnableHTTP2 = true
	srv.StartTLS()
	t.Cleanup(srv.Close)
	f.client = codefoundryv1connect.NewEventServiceClient(srv.Client(), srv.URL)
	return f
}

type eventStream struct {
	t *testing.T
	s *connect.ServerStreamForClient[v1.Event]
}

func (f *eventsFixture) watch(t *testing.T, ctx context.Context, sources ...v1.EventSource) *eventStream {
	t.Helper()
	s, err := f.client.Watch(ctx, connect.NewRequest(&v1.WatchEventsRequest{Sources: sources}))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = s.Close() })
	return &eventStream{t: t, s: s}
}

func (e *eventStream) next() *v1.Event {
	e.t.Helper()
	if !e.s.Receive() {
		e.t.Fatalf("stream ended: %v", e.s.Err())
	}
	return e.s.Msg()
}

// sourceStream is EventService.Watch on one source of deps, the stream the GUI and
// `code-foundry events --source` read: Receive skips heartbeats and Msg is the source's
// own event.
type sourceStream[T any] struct {
	s    *connect.ServerStreamForClient[v1.Event]
	pick func(*v1.Event) T
	msg  T
}

func watchSource[T any](t *testing.T, ctx context.Context, deps EventsDeps, src v1.EventSource, pick func(*v1.Event) T) *sourceStream[T] {
	t.Helper()
	done := make(chan struct{})
	t.Cleanup(func() { close(done) })
	deps.Done = done
	route := NewEvents(deps).Route()
	mux := http.NewServeMux()
	mux.Handle(route.Path, route.Handler)
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	s, err := codefoundryv1connect.NewEventServiceClient(srv.Client(), srv.URL).Watch(ctx, connect.NewRequest(&v1.WatchEventsRequest{Sources: []v1.EventSource{src}}))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = s.Close() })
	return &sourceStream[T]{s: s, pick: pick}
}

func (e *sourceStream[T]) Receive() bool {
	for e.s.Receive() {
		if e.s.Msg().GetHeartbeat() == nil {
			e.msg = e.pick(e.s.Msg())
			return true
		}
	}
	return false
}

func (e *sourceStream[T]) Msg() T     { return e.msg }
func (e *sourceStream[T]) Err() error { return e.s.Err() }

// describe renders an event compactly for order assertions.
func describe(ev *v1.Event) string {
	switch e := ev.GetEvent().(type) {
	case *v1.Event_Project:
		switch r := e.Project.GetEvent().(type) {
		case *v1.ProjectEvent_Snapshot:
			return fmt.Sprintf("project.snapshot(%d)", len(r.Snapshot.GetProjects()))
		case *v1.ProjectEvent_ProjectUpdated:
			return "project.updated " + r.ProjectUpdated.GetName()
		case *v1.ProjectEvent_ProjectRemovedId:
			return "project.removed"
		case *v1.ProjectEvent_WorktreeDetailUpdated:
			return "project.detail " + r.WorktreeDetailUpdated.GetPath()
		case *v1.ProjectEvent_WorktreeFilesChanged:
			return fmt.Sprintf("project.files %s %d", r.WorktreeFilesChanged.GetPath(), len(r.WorktreeFilesChanged.GetFiles()))
		default:
			return "project.other"
		}
	case *v1.Event_Workspace:
		switch w := e.Workspace.GetEvent().(type) {
		case *v1.WorkspaceEvent_Snapshot:
			return fmt.Sprintf("workspace.snapshot(%d)", len(w.Snapshot.GetWorkspaces()))
		case *v1.WorkspaceEvent_Updated:
			return "workspace.updated " + w.Updated.GetName()
		case *v1.WorkspaceEvent_RemovedId:
			return "workspace.removed " + w.RemovedId
		default:
			return "workspace.other"
		}
	case *v1.Event_Terminal:
		if u := e.Terminal.GetUpdated(); u != nil {
			return "terminal.updated " + u.GetId()
		}
		return "terminal.removed " + e.Terminal.GetRemovedId()
	case *v1.Event_ThreadList:
		switch x := e.ThreadList.GetEvent().(type) {
		case *v1.ThreadListEvent_Snapshot:
			return fmt.Sprintf("thread.snapshot(%d)", len(x.Snapshot.GetThreads()))
		case *v1.ThreadListEvent_Updated:
			return "thread.updated " + x.Updated.GetId() + " " + x.Updated.GetStatus().String()
		case *v1.ThreadListEvent_RemovedId:
			return "thread.removed_id " + x.RemovedId
		default:
			return "thread.other"
		}
	case *v1.Event_Gh:
		if p := e.Gh.GetPolled(); p != nil {
			return "gh.polled " + p.GetLastError()
		}
		if e.Gh.GetDashboardUpdated() != nil {
			return "gh.dashboard"
		}
		if p := e.Gh.GetRepoActivityUpdated(); p != nil {
			return "gh.activity " + p.GetRepoSlug()
		}
		if p := e.Gh.GetBranchPullRequestsUpdated(); p != nil {
			return "gh.branch " + p.GetRepoSlug() + " " + p.GetHeadRef()
		}
		return "gh.viewer"
	case *v1.Event_Gitops:
		switch g := e.Gitops.GetEvent().(type) {
		case *v1.GitOpsEvent_Snapshot:
			return fmt.Sprintf("gitops.snapshot(%d)", len(g.Snapshot.GetOps()))
		case *v1.GitOpsEvent_Queued:
			return "gitops.queued " + g.Queued.GetKind().String()
		case *v1.GitOpsEvent_Started:
			return "gitops.started " + g.Started.GetKind().String()
		case *v1.GitOpsEvent_Finished:
			return "gitops.finished " + g.Finished.GetKind().String() + " " + g.Finished.GetState().String()
		default:
			return "gitops.other"
		}
	case *v1.Event_Settings:
		if sn := e.Settings.GetSnapshot(); sn != nil {
			return fmt.Sprintf("settings.snapshot(%d)", sn.GetRevision())
		}
		return "settings.other"
	case *v1.Event_Update:
		if st := e.Update.GetStatus(); st != nil {
			return "update.status " + st.GetState().String()
		}
		return "update.other"
	case *v1.Event_Thread:
		switch th := e.Thread.GetEvent().(type) {
		case *v1.ThreadEvent_PendingSnapshot:
			return fmt.Sprintf("thread.pending_snapshot(%d)", len(th.PendingSnapshot.GetThreads()))
		case *v1.ThreadEvent_Appended:
			return "thread.appended " + th.Appended.GetThreadId() + " " + th.Appended.GetItem().GetId()
		case *v1.ThreadEvent_Updated:
			return "thread.updated " + th.Updated.GetThreadId() + " " + th.Updated.GetItem().GetId()
		case *v1.ThreadEvent_Pending:
			return fmt.Sprintf("thread.pending_list %s %d", th.Pending.GetThreadId(), len(th.Pending.GetPending()))
		default:
			return "thread.other"
		}
	case *v1.Event_Ui:
		if p := e.Ui.GetOpenPalette(); p != nil {
			return "ui.palette " + p.GetQuery()
		}
		return "ui.other"
	}
	return "?"
}

func TestEventsSnapshotOrderThenLive(t *testing.T) {
	f := newEventsFixture(t)
	ctx := t.Context()
	f.project.Put(projectNamed("a"))
	t1, _ := f.term.Create(ctx, terminal.Spec{Argv: []string{"zsh"}})
	t2, _ := f.term.Create(ctx, terminal.Spec{Argv: []string{"zsh"}, Labels: map[string]string{"kind": "shell", "thread": "s1"}})
	f.th.Put(thread.Thread{ID: "s1", State: thread.StateConnected, Status: thread.StatusIdle})
	f.th.Put(thread.Thread{ID: "s2", State: thread.StateConnected, CreatedAt: time.Unix(1, 0)})
	f.th.PutItems("s2", thread.Item{ID: "perm-r1", Kind: thread.KindPermission, Request: &thread.Request{RequestID: "r1", ToolName: "Write", State: thread.RequestPending}})
	f.gh.SetRepo(gh.RepoState{Slug: "o/b"})
	f.gh.SetRepo(gh.RepoState{Slug: "o/a"})
	_, _ = f.gitops.Fetch(ctx, gitops.FetchOptions{WorktreePath: "/code/a"})
	f.ws.Put(workspace.Workspace{ID: "w-1", Name: "login", Members: []string{"a"}})

	s := f.watch(t, ctx)
	want := []string{
		"project.snapshot(1)",
		"workspace.snapshot(1)",
		"terminal.updated " + t1.ID,
		"terminal.updated " + t2.ID,
		"thread.snapshot(2)",
		"thread.pending_snapshot(1)",
		"gh.viewer",
		"gh.polled ",
		"gh.dashboard",
		"gh.activity o/a",
		"gh.activity o/b",
		"gitops.snapshot(1)",
		"settings.snapshot(1)",
		"update.status UPDATE_STATE_IDLE",
	}
	for i, w := range want {
		if got := describe(s.next()); got != w {
			t.Fatalf("snapshot event %d = %q, want %q", i, got, w)
		}
	}

	// Live events from every source, each in its own source's order.
	f.project.Put(projectNamed("b"))
	if got := describe(s.next()); got != "project.updated b" {
		t.Fatalf("got %q, want project.updated b", got)
	}
	f.ws.Put(workspace.Workspace{ID: "w-2", Name: "billing"})
	if got := describe(s.next()); got != "workspace.updated billing" {
		t.Fatalf("got %q, want workspace.updated billing", got)
	}
	if err := f.ws.Remove(ctx, "w-2"); err != nil {
		t.Fatal(err)
	}
	if got := describe(s.next()); got != "workspace.removed w-2" {
		t.Fatalf("got %q, want workspace.removed w-2", got)
	}
	_ = f.term.Exit(t1.ID, 0)
	if got := describe(s.next()); got != "terminal.updated "+t1.ID {
		t.Fatalf("got %q, want terminal update", got)
	}
	_ = f.term.Remove(ctx, t1.ID)
	if got := describe(s.next()); got != "terminal.removed "+t1.ID {
		t.Fatalf("got %q, want terminal removal", got)
	}
	f.th.Put(thread.Thread{ID: "s1", State: thread.StateConnected, Status: thread.StatusNeedsAttention})
	if got := describe(s.next()); got != "thread.updated s1 THREAD_STATUS_NEEDS_ATTENTION" {
		t.Fatalf("got %q, want thread update", got)
	}
	if _, err := f.th.Respond(ctx, "s2", "r1", thread.Decision{Allow: true}); err != nil {
		t.Fatal(err)
	}
	// Only the pending list travels on the event stream; the item update stays on
	// the thread's Watch.
	if got := describe(s.next()); got != "thread.pending_list s2 0" {
		t.Fatalf("got %q, want thread.pending_list s2 0", got)
	}
	f.gh.SetViewer(gh.ViewerState{Authenticated: true})
	if got := describe(s.next()); got != "gh.viewer" {
		t.Fatalf("got %q, want gh.viewer", got)
	}
	f.gh.SetPoll(gh.PollState{FetchedAt: time.Now(), LastError: "boom"})
	if got := describe(s.next()); got != "gh.polled boom" {
		t.Fatalf("got %q, want gh.polled boom", got)
	}
	_, _ = f.gitops.Push(ctx, gitops.PushOptions{WorktreePath: "/code/a"})
	for _, w := range []string{"gitops.started GIT_OP_KIND_PUSH", "gitops.finished GIT_OP_KIND_PUSH GIT_OP_STATE_SUCCEEDED"} {
		if got := describe(s.next()); got != w {
			t.Fatalf("got %q, want %q", got, w)
		}
	}
	// Phase 3a events.
	f.gh.SetDashboard(gh.Dashboard{})
	f.gh.SetActivity("o/a", gh.RepoActivity{})
	f.gh.SetBranchPullRequests(gh.BranchPullRequests{Slug: "o/a", HeadRef: "feat"})
	// Separate bus topics: order across them is not kept.
	got := []string{describe(s.next()), describe(s.next()), describe(s.next())}
	slices.Sort(got)
	if want := []string{"gh.activity o/a", "gh.branch o/a feat", "gh.dashboard"}; !slices.Equal(got, want) {
		t.Fatalf("got %q, want %q", got, want)
	}
	f.project.publish(project.WorktreeDetailUpdated{ProjectID: "r", Path: "/code/a"})
	if got := describe(s.next()); got != "project.detail /code/a" {
		t.Fatalf("got %q, want project.detail", got)
	}
	f.project.publish(project.WorktreeFilesChanged{ProjectID: "r", Path: "/code/a", Files: []project.ChangedFile{{Path: "a.go", Op: project.FileModified}}})
	if got := describe(s.next()); got != "project.files /code/a 1" {
		t.Fatalf("got %q, want project.files", got)
	}
	n := command.BusEmitter{Bus: f.bus}.Emit(&v1.UiIntent{Intent: &v1.UiIntent_OpenPalette_{OpenPalette: &v1.UiIntent_OpenPalette{Query: "x"}}})
	if n != 1 {
		t.Errorf("Emit delivered to %d, want 1 (the events stream)", n)
	}
	if got := describe(s.next()); got != "ui.palette x" {
		t.Fatalf("got %q, want ui.palette x", got)
	}
	// The labels that place thread terminals survive the mapping.
	if l := f.term.List(ctx); len(l) != 1 || l[0].Labels["thread"] != "s1" {
		t.Fatalf("list = %v", l)
	}
}

func TestEventsSourceFilter(t *testing.T) {
	tests := []struct {
		name    string
		sources []v1.EventSource
		want    string // first event after the trigger sequence below
	}{
		{"ui only", []v1.EventSource{v1.EventSource_EVENT_SOURCE_UI}, "ui.palette go"},
		{"terminal only", []v1.EventSource{v1.EventSource_EVENT_SOURCE_TERMINAL}, "terminal.updated fake-1"},
		{"project and ui", []v1.EventSource{v1.EventSource_EVENT_SOURCE_UI, v1.EventSource_EVENT_SOURCE_PROJECT}, "project.snapshot(0)"},
		{"thread only", []v1.EventSource{v1.EventSource_EVENT_SOURCE_THREAD_LIST}, "thread.snapshot(0)"},
		{"gh only", []v1.EventSource{v1.EventSource_EVENT_SOURCE_GH}, "gh.viewer"},
		{"gitops only", []v1.EventSource{v1.EventSource_EVENT_SOURCE_GITOPS}, "gitops.snapshot(0)"},
		{"settings only", []v1.EventSource{v1.EventSource_EVENT_SOURCE_SETTINGS}, "settings.snapshot(1)"},
		{"update only", []v1.EventSource{v1.EventSource_EVENT_SOURCE_UPDATE}, "update.status UPDATE_STATE_IDLE"},
		{"workspace only", []v1.EventSource{v1.EventSource_EVENT_SOURCE_WORKSPACE}, "workspace.snapshot(0)"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			f := newEventsFixture(t)
			ctx := t.Context()
			// Watch returns once headers arrive, so a source with no snapshot still
			// has its subscription in place.
			s := f.watch(t, ctx, tt.sources...)
			f.gh.SetViewer(gh.ViewerState{})
			_, _ = f.term.Create(ctx, terminal.Spec{Argv: []string{"zsh"}})
			command.BusEmitter{Bus: f.bus}.Emit(&v1.UiIntent{Intent: &v1.UiIntent_OpenPalette_{OpenPalette: &v1.UiIntent_OpenPalette{Query: "go"}}})
			if got := describe(s.next()); got != tt.want {
				t.Fatalf("first event = %q, want %q", got, tt.want)
			}
		})
	}
}

func TestEventsResyncsSourceAfterDrops(t *testing.T) {
	f := newEventsFixture(t)
	ctx := t.Context()
	s := f.watch(t, ctx, v1.EventSource_EVENT_SOURCE_PROJECT, v1.EventSource_EVENT_SOURCE_UI)
	if got := describe(s.next()); got != "project.snapshot(0)" {
		t.Fatalf("first = %q", got)
	}
	// Overflow the stream's hub queue while the client is not reading (more than the
	// HTTP/2 flow-control windows the handler can fill first, plus hubClientBuffer).
	big := strings.Repeat("x", 4096)
	for i := range 5000 {
		f.project.Put(project.Project{ID: fmt.Sprint(i % 3), Name: fmt.Sprint(i), Path: big})
	}
	for {
		ev := s.next()
		if snap := ev.GetProject().GetSnapshot(); snap != nil && len(snap.GetProjects()) == 3 {
			break
		}
	}
	// The stream is still live for the other sources.
	command.BusEmitter{Bus: f.bus}.Emit(&v1.UiIntent{Intent: &v1.UiIntent_OpenPalette_{OpenPalette: &v1.UiIntent_OpenPalette{Query: "after"}}})
	for {
		if describe(s.next()) == "ui.palette after" {
			return
		}
	}
}

// The ui source's snapshot is the standing intents: a window that connects learns them first.
func TestEventsUISnapshotIsStanding(t *testing.T) {
	b := bus.New()
	held := &v1.UiIntent{Intent: &v1.UiIntent_OpenPalette_{OpenPalette: &v1.UiIntent_OpenPalette{Query: "standing"}}}
	events := NewEvents(EventsDeps{Bus: b, Standing: []Standing{func() []*v1.UiIntent { return []*v1.UiIntent{held} }}})
	route := events.Route()
	mux := http.NewServeMux()
	mux.Handle(route.Path, route.Handler)
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	client := codefoundryv1connect.NewEventServiceClient(srv.Client(), srv.URL)
	s, err := client.Watch(t.Context(), connect.NewRequest(&v1.WatchEventsRequest{Sources: []v1.EventSource{v1.EventSource_EVENT_SOURCE_UI}}))
	if err != nil {
		t.Fatal(err)
	}
	stream := &eventStream{t: t, s: s}
	if got := describe(stream.next()); got != "ui.palette standing" {
		t.Fatalf("first event = %q, want the standing intent", got)
	}
	command.BusEmitter{Bus: b}.Emit(&v1.UiIntent{Intent: &v1.UiIntent_OpenPalette_{OpenPalette: &v1.UiIntent_OpenPalette{Query: "live"}}})
	if got := describe(stream.next()); got != "ui.palette live" {
		t.Fatalf("then %q, want the live intent", got)
	}
}

func TestEventsDoneEndsStream(t *testing.T) {
	f := newEventsFixture(t)
	ctx := t.Context()
	s := f.watch(t, ctx, v1.EventSource_EVENT_SOURCE_UI)
	close(f.done)
	for s.s.Receive() {
	}
	if err := s.s.Err(); err != nil {
		t.Errorf("stream ended with %v, want clean end", err)
	}
}

// A terminal resync must also retract terminals the client knows but that were removed
// while its events were being dropped; terminal.proto has no snapshot message.
func TestTerminalSourceSnapshotRetractsRemoved(t *testing.T) {
	ctx := context.Background()
	fake := terminaltest.New(nil)
	a, _ := fake.Create(ctx, terminal.Spec{Argv: []string{"a"}})
	b, _ := fake.Create(ctx, terminal.Spec{Argv: []string{"b"}})
	src := &terminalSource{store: fake, bus: fake.Bus(), known: map[string]bool{}}

	tests := []struct {
		name   string
		mutate func()
		want   []string
	}{
		{"initial", func() {}, []string{"terminal.updated " + a.ID, "terminal.updated " + b.ID}},
		{"a removed, c added", func() {
			_ = fake.Exit(a.ID, 0)
			_ = fake.Remove(ctx, a.ID)
			_, _ = fake.Create(ctx, terminal.Spec{Argv: []string{"c"}})
		}, []string{"terminal.updated " + b.ID, "terminal.updated fake-3", "terminal.removed " + a.ID}},
		{"nothing changed", func() {}, []string{"terminal.updated " + b.ID, "terminal.updated fake-3"}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			tt.mutate()
			var got []string
			for _, ev := range src.snapshot(ctx) {
				got = append(got, describe(ev))
			}
			if fmt.Sprint(got) != fmt.Sprint(tt.want) {
				t.Fatalf("snapshot = %v, want %v", got, tt.want)
			}
		})
	}
	// A live removal also forgets the id, so the next snapshot does not retract it again.
	src.wrap(terminal.Event{RemovedID: b.ID})
	if src.known[b.ID] {
		t.Fatal("removed id still known")
	}
}
