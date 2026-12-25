package thread

import (
	"bytes"
	"context"
	"errors"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
)

// askQueue stands in for the queue: it settles what is answered, and notes what is dropped.
type askQueue struct {
	m *Manager

	mu       sync.Mutex
	answered []Decision
	dropped  []string
}

func (q *askQueue) AnswerAppAsk(ctx context.Context, id string, d Decision) error {
	q.mu.Lock()
	q.answered = append(q.answered, d)
	q.mu.Unlock()
	q.m.SettleAppAsk(ctx, id, d)
	return nil
}

func (q *askQueue) DropAppAsks(_ context.Context, id string) {
	q.mu.Lock()
	defer q.mu.Unlock()
	q.dropped = append(q.dropped, id)
}

func (q *askQueue) drops() []string {
	q.mu.Lock()
	defer q.mu.Unlock()
	return slices.Clone(q.dropped)
}

func (e *env) queue() *askQueue {
	q := &askQueue{m: e.m}
	e.m.SetAppAsks(q)
	return q
}

// brew is a request of thread id's to run a command.
func brew(id, thread string) AppAsk {
	return AppAsk{ID: id, ThreadID: thread, At: time.Now(), Title: "Run this command outside the sandbox?", Command: "brew install jq", Reason: "jq is missing",
		App: AppRequest{Action: "terminal.new", Summary: "Run brew install jq", Allow: "Run once", Deny: "Deny", InThread: true}}
}

func (e *env) openAsk(a AppAsk) {
	e.t.Helper()
	if err := e.m.OpenAppAsk(e.ctx(), a); err != nil {
		e.t.Fatal(err)
	}
}

// appItem is the item of request id on thread.
func (e *env) appItem(thread, id string) Item {
	e.t.Helper()
	for _, it := range e.items(thread).Items {
		if it.Request != nil && it.Request.RequestID == id {
			return it
		}
	}
	e.t.Fatalf("%s has no item of request %s", thread, id)
	return Item{}
}

// A request is a permission question on its thread that is there beside whatever else the
// thread does: it stops nothing, and it needs no process.
func TestAppAsk(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	q := e.queue()
	s := e.stopped("asker")
	was := e.snapshot(s.ID)
	e.openAsk(brew("rq-1", s.ID))
	e.openAsk(brew("rq-1", s.ID)) // as at a daemon's start: it is there already

	got := e.snapshot(s.ID)
	if got.Status != StatusNeedsAttention || got.StatusReason != "permission: Run brew install jq" || got.State != StateDisconnected {
		t.Errorf("thread shows %v %q, %v", got.Status, got.StatusReason, got.State)
	}
	if n := got.Needs(); n != NeedRequest {
		t.Errorf("thread needs %q, want a request", n)
	}
	var on []Item
	for _, it := range e.items(s.ID).Items {
		if it.Request != nil && it.Request.App != nil {
			on = append(on, it)
		}
	}
	if len(on) != 1 {
		t.Fatalf("%d items, want 1", len(on))
	}
	r := on[0].Request
	if on[0].Kind != KindPermission || r.State != RequestPending || r.Title != "Run this command outside the sandbox?" || r.Description != "jq is missing" ||
		r.InputJSON != `{"command":"brew install jq"}` || *r.App != brew("", "").App {
		t.Errorf("item = %+v, app %+v", r, r.App)
	}
	if p := e.items(s.ID).Pending; len(p) != 1 || p[0].RequestID != "rq-1" {
		t.Errorf("pending = %+v", p)
	}

	it, err := e.m.Respond(e.ctx(), s.ID, "rq-1", Decision{Allow: true, ForSession: true})
	if err != nil {
		t.Fatal(err)
	}
	if it.Request.State != RequestAllowed || it.Request.Decision != "allow_session" {
		t.Errorf("answered = %+v", it.Request)
	}
	if len(q.answered) != 1 || !q.answered[0].Allow || !q.answered[0].ForSession {
		t.Errorf("the queue got %+v", q.answered)
	}
	if got := e.snapshot(s.ID); got.Status != was.Status || got.StatusReason != was.StatusReason || got.Needs() != was.Needs() {
		t.Errorf("after the answer the thread shows %v %q (needs %q), before the request %v %q (needs %q)", got.Status, got.StatusReason, got.Needs(), was.Status, was.StatusReason, was.Needs())
	}
	if _, err := e.m.Respond(e.ctx(), s.ID, "rq-1", Decision{Allow: true}); !errors.Is(err, ErrNotFound) || !strings.Contains(err.Error(), "no longer pending: allowed") {
		t.Errorf("a second answer: %v", err)
	}
	if _, err := e.m.Respond(e.ctx(), s.ID, "rq-none", Decision{Allow: true}); !errors.Is(err, ErrNotFound) {
		t.Errorf("an answer to no request: %v", err)
	}
}

// A worker's request is the user's to answer. It stands on the sidebar's thread above it,
// however far up, whose Claude hears nothing of it, and the worker reads as waiting.
func TestAppAskOfAWorker(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	e.queue()
	lead := e.stopped("lead")
	mid := e.worker("mid", lead.ID)
	w := e.worker("Builder", mid.ID)
	e.openAsk(brew("rq-1", w.ID))

	up := e.appItem(lead.ID, "rq-1-w").Request
	if p := up.PassedUp; p == nil || p.From != w.ID || p.FromName != "Builder" || p.WorkerRequest != "rq-1" || !p.Auto || up.App == nil {
		t.Errorf("on the lead: %+v, passed up %+v", up, up.PassedUp)
	}
	if got := e.snapshot(lead.ID); got.Status != StatusNeedsAttention || !strings.HasPrefix(got.StatusReason, "permission: Builder asks: Run ") || got.Needs() != NeedRequest {
		t.Errorf("lead shows %v %q, needs %q", got.Status, got.StatusReason, got.Needs())
	}
	if got := e.snapshot(w.ID); got.Status == StatusNeedsAttention || got.StatusReason != "waiting on the user" || got.Needs() != NeedNone {
		t.Errorf("worker shows %v %q, needs %q", got.Status, got.StatusReason, got.Needs())
	}
	if n := len(wakes(e.items(lead.ID).Items)) + len(wakes(e.items(mid.ID).Items)); n != 0 {
		t.Errorf("%d wakes above the worker", n)
	}
	// Answered on the lead, it is answered on both.
	if _, err := e.m.Respond(e.ctx(), lead.ID, "rq-1-w", Decision{Message: "no"}); err != nil {
		t.Fatal(err)
	}
	for thread, id := range map[string]string{lead.ID: "rq-1-w", w.ID: "rq-1"} {
		if r := e.appItem(thread, id).Request; r.State != RequestDenied || r.Message != "no" {
			t.Errorf("on %s: %v %q", thread, r.State, r.Message)
		}
		if got := e.snapshot(thread); got.Status == StatusNeedsAttention || got.StatusReason == "waiting on the user" {
			t.Errorf("%s still shows %v %q", thread, got.Status, got.StatusReason)
		}
	}
}

// A request that the user allowed too late is asked again in place, with its new words, on the
// worker and on the thread above it that shows it, and is answered again.
func TestAppAskAskedAgain(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	e.queue()
	lead := e.stopped("lead")
	w := e.worker("Builder", lead.ID)
	a := AppAsk{ID: "rq-1", ThreadID: w.ID, At: time.Now(), Title: "Start a thread in Auto?", Text: "Fix the build.",
		App: AppRequest{Action: "thread.new", Summary: "Start a thread in Auto", Note: "It runs in ~/repo.", Allow: "Start thread", Deny: "Deny"}}
	e.openAsk(a)
	if r := e.appItem(w.ID, "rq-1").Request; r.InputJSON != `{"text":"Fix the build."}` {
		t.Errorf("the box: %s", r.InputJSON)
	}
	if _, err := e.m.Respond(e.ctx(), lead.ID, "rq-1-w", Decision{Allow: true}); err != nil {
		t.Fatal(err)
	}
	a.App.Note = "It runs in a new worktree of repo."
	if err := e.m.ReaskAppAsk(e.ctx(), a); err != nil {
		t.Fatal(err)
	}
	for thread, id := range map[string]string{lead.ID: "rq-1-w", w.ID: "rq-1"} {
		r := e.appItem(thread, id).Request
		if r.State != RequestPending || r.Decision != "" || r.App.Note != a.App.Note {
			t.Errorf("on %s: %v %q, note %q", thread, r.State, r.Decision, r.App.Note)
		}
		if thread == lead.ID && (r.PassedUp == nil || r.PassedUp.From != w.ID) {
			t.Errorf("on the lead it is no longer the worker's: %+v", r.PassedUp)
		}
	}
	if got := e.snapshot(lead.ID); got.Status != StatusNeedsAttention || !strings.HasPrefix(got.StatusReason, "permission: Builder asks: Start a thread") {
		t.Errorf("lead shows %v %q", got.Status, got.StatusReason)
	}
	if _, err := e.m.Respond(e.ctx(), w.ID, "rq-1", Decision{Message: "no"}); err != nil {
		t.Fatalf("answered again: %v", err)
	}
	if r := e.appItem(lead.ID, "rq-1-w").Request; r.State != RequestDenied {
		t.Errorf("on the lead after the second answer: %v", r.State)
	}
}

// A worker stays when its archive fails with that of the thread above it. What that one showed
// for it moves to the worker then, or nobody could answer it.
func TestAppAskMovesWhenItsHostIsArchived(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	e.queue()
	lead := e.stopped("lead")
	w := e.worker("Builder", lead.ID)
	e.openAsk(brew("rq-1", w.ID))
	e.m.update(lead.ID, false, func(rec *record) { rec.s.ArchivedAt = time.Now() })
	e.waitFor(w.ID, "its request", func(s Thread) bool { return strings.HasPrefix(s.StatusReason, "permission: Run brew") })
	if _, err := e.m.Respond(e.ctx(), w.ID, "rq-1", Decision{Allow: true}); err != nil {
		t.Error(err)
	}
}

// A request goes with its thread.
func TestAppAskEndsWithItsThread(t *testing.T) {
	t.Parallel()
	for name, end := range map[string]func(e *env, id string){
		"archived": func(e *env, id string) { e.archive(id) },
		"removed": func(e *env, id string) {
			if err := e.m.Remove(e.ctx(), id); err != nil {
				e.t.Fatal(err)
			}
		},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			e := newEnv(t)
			q := e.queue()
			lead := e.stopped("lead")
			w := e.worker("Builder", lead.ID)
			e.openAsk(brew("rq-1", w.ID))
			end(e, w.ID)
			if !slices.Contains(q.drops(), w.ID) {
				t.Errorf("the queue still has it: %q", q.drops())
			}
			if open := e.m.openAppAsks(); len(open) != 0 {
				t.Errorf("open: %q", open)
			}
			if r := e.appItem(lead.ID, "rq-1-w").Request; r.State != RequestCancelled {
				t.Errorf("on the lead: %v", r.State)
			}
			if got := e.snapshot(lead.ID); got.Status == StatusNeedsAttention {
				t.Errorf("the lead still shows %v %q", got.Status, got.StatusReason)
			}
			if err := e.m.OpenAppAsk(e.ctx(), brew("rq-2", w.ID)); err == nil {
				t.Error("it can still ask")
			}
		})
	}
}

// What runs for a thread that has ended its turn is something it waits for, and the end wakes
// it, also when it is stopped.
func TestAppRunWakesItsThread(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	e.queue()
	s := e.stopped("asker")
	e.setThread(s.ID, StateDisconnected, StatusNeedsAttention, "finished")
	e.m.AppRunStarted(s.ID, "rq-1")
	if got := e.snapshot(s.ID); got.StatusReason != "waiting on 1 shell" {
		t.Errorf("while it runs: %q", got.StatusReason)
	}
	sent := make(chan struct{})
	if err := e.m.TellAppAsk(s.ID, AppWake{RequestID: "rq-1", Title: "Your command ended", Body: "It printed nothing.", Payload: map[string]string{"kind": "request"}},
		func(context.Context) { close(sent) }); err != nil {
		t.Fatal(err)
	}
	e.m.AppRunEnded(s.ID, "rq-1")
	items := e.waitItems(s.ID, "the wake", func(items []Item) bool { return len(wakes(items)) == 1 })
	if text := wakes(items)[0].Text; !strings.Contains(text, "Your command ended") || !strings.Contains(text, "It printed nothing.") {
		t.Errorf("woken with %q", text)
	}
	select {
	case <-sent:
	case <-e.ctx().Done():
		t.Error("nobody said that it was sent")
	}
}

// A thread is sandboxed until its Claude says otherwise, which it does as each turn begins.
func TestSandboxedIsWhatClaudeSays(t *testing.T) {
	t.Parallel()
	capture, err := os.ReadFile(fixturePath("text-table"))
	if err != nil {
		t.Fatal(err)
	}
	for says, want := range map[string]bool{`"sandbox_enabled":false,`: false, `"sandbox_enabled":true,`: true, `"sandbox_enabled":"off",`: true, ``: true} {
		t.Run(says, func(t *testing.T) {
			t.Parallel()
			const init = `"subtype":"init",`
			if !bytes.Contains(capture, []byte(init)) {
				t.Fatal("the capture has no init message")
			}
			path := filepath.Join(t.TempDir(), "capture.jsonl")
			if err := os.WriteFile(path, bytes.ReplaceAll(capture, []byte(init), []byte(init+says)), 0o600); err != nil {
				t.Fatal(err)
			}
			e := newFixtureEnvAt(t, path, nil)
			s := e.connected(CreateOptions{Name: "s"})
			if !e.m.Sandboxed(s.ID) {
				t.Error("not sandboxed before its first turn")
			}
			if _, err := e.m.Send(e.ctx(), s.ID, Message{Text: "table"}); err != nil {
				t.Fatal(err)
			}
			e.waitFor(s.ID, "the end of its turn", func(s Thread) bool { return s.StatusReason == "finished" })
			if got := e.m.Sandboxed(s.ID); got != want {
				t.Errorf("sandboxed = %v, want %v", got, want)
			}
		})
	}
	if e := newEnv(t); !e.m.Sandboxed("s-none") {
		t.Error("a thread that is not there is not sandboxed")
	}
}

// openAppAsks are the ids of the open requests, for tests.
func (m *Manager) openAppAsks() []string {
	m.mu.Lock()
	defer m.mu.Unlock()
	return slices.Sorted(maps.Keys(m.asks))
}
