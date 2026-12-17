package command_test

import (
	"errors"
	"slices"
	"strings"
	"testing"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func TestEmberRequestRecall(t *testing.T) {
	f := newEmberFixture(t)
	f.invoke(t, "ember.enable", nil)
	id := f.store.Snapshot().Status.ThreadID
	start := time.Date(2026, 10, 20, 23, 59, 0, 0, time.Local)
	f.threads.PutItems(id,
		thread.Item{ID: "orig", Kind: thread.KindUserMessage, Text: "Redesign the dashboard", CreatedAt: start},
		thread.Item{ID: "chat", Kind: thread.KindUserMessage, Text: "Hello", CreatedAt: start.Add(time.Minute)},
		thread.Item{ID: "choice", Kind: thread.KindUserMessage, Text: "Leave the shortcuts alone", CreatedAt: start.Add(time.Hour)},
		thread.Item{ID: "next", Kind: thread.KindUserMessage, Text: "Continue request [orig]\nSmaller icons", CreatedAt: start.Add(2 * time.Hour)},
		thread.Item{ID: "review", Kind: thread.KindUserMessage, Text: "Review request [orig]\nHold publishing", CreatedAt: start.Add(3 * time.Hour)},
		thread.Item{ID: "wake", Kind: thread.KindUserMessage, Text: "Review request [orig]\nWrong sender", Origin: thread.OriginWake},
	)
	worker := thread.Thread{ID: "s-work", Name: "Design worker", Report: thread.Report{Status: thread.ReportDone, Summary: "Mockups ready", At: start}}
	f.threads.Put(worker)
	res := f.invoke(t, "ember.request.messages", map[string]string{"limit": "2"})
	if lines := strings.Split(res.Message, "\n"); len(lines) != 3 || !strings.Contains(lines[0], " review Review request") || !strings.Contains(lines[1], " next ") ||
		lines[2] != "More matches: narrow the search, or go on with --after next" {
		t.Fatalf("messages = %q", res.Message)
	}
	f.invoke(t, "ember.request.add", map[string]string{"id": "orig", "title": "Admin"})
	p := f.invoke(t, "ember.task.add", map[string]string{"title": "Dashboard", "request": "orig"}).JSON.(pageapi.EmberTaskSummary)
	sub := f.invoke(t, "ember.task.add", map[string]string{"title": "Layout", "parent": p.ID, "thread": worker.ID}).JSON.(pageapi.EmberTaskSummary)
	f.invoke(t, "ember.task.done", map[string]string{"id": sub.ID, "outcome": "See docs/header.html"})
	legacy := f.invoke(t, "ember.task.add", map[string]string{"title": "Notes"}).JSON.(pageapi.EmberTaskSummary)
	f.invoke(t, "ember.request.link", map[string]string{"id": "orig", "task": legacy.ID})
	f.invoke(t, "ember.request.link", map[string]string{"id": "orig", "item": "choice", "decision": "true"})
	for _, q := range []string{"redesign", "ADMIN", "shortcuts", "icons", "publishing", "header.html", "s-work", "design worker", "mockups", "Layout", legacy.ID} {
		r := f.invoke(t, "ember.request.list", map[string]string{"query": q, "from": "2026-10-20", "to": "2026-10-20"})
		if !strings.HasPrefix(r.Message, "2026-10-20 orig Admin") || strings.Contains(r.Message, "\n") {
			t.Errorf("search %q = %+v", q, r)
		}
	}
	for _, args := range []map[string]string{{"query": "hello"}, {"query": "wrong sender"}, {"from": "2026-10-21"}, {"to": "2026-10-19"}} {
		res := f.invoke(t, "ember.request.list", args)
		if res.Message != "no matching requests" {
			t.Errorf("%+v: %s", args, res.Message)
		}
	}
	if msgs := f.invoke(t, "ember.request.messages", map[string]string{"from": "2026-10-21", "query": "SHORTCUTS"}).Message; !strings.Contains(msgs, " choice [decision orig] Leave") || strings.Contains(msgs, "\n") {
		t.Fatalf("decision = %q", msgs)
	}
	show := f.invoke(t, "ember.request.show", map[string]string{"id": "orig"})
	v := show.JSON.(command.EmberRequestDetail)
	if !slices.Equal(v.Request.TaskIDs, []string{p.ID, legacy.ID}) || len(v.Tasks) != 3 || len(v.Messages) != 4 || v.Tasks[1].Thread.ReportSummary != "Mockups ready" || v.Messages[3].Kind != "decision" {
		t.Fatalf("detail = %+v", v)
	}
	for _, want := range []string{"Redesign", "Smaller icons", "Hold publishing", "docs/header.html", "Mockups ready", "decision"} {
		if !strings.Contains(show.Message, want) {
			t.Errorf("show missing %s: %s", want, show.Message)
		}
	}
	for _, args := range []map[string]string{{"from": "2026-02-29"}, {"to": "Thursday"}, {"from": "2026-10-21", "to": "2026-10-20"}, {"limit": "-1"}} {
		if _, err := f.reg.Invoke(t.Context(), command.Context{}, "ember.request.list", args); !errors.Is(err, command.ErrInvalidArgs) {
			t.Errorf("bad filter %+v: %v", args, err)
		}
	}
}

func TestEmberRequestAccessAndStart(t *testing.T) {
	f := newEmberFixture(t)
	f.invoke(t, "ember.enable", nil)
	id := f.store.Snapshot().Status.ThreadID
	f.threads.PutItems(id, thread.Item{ID: "m", Kind: thread.KindUserMessage, Text: "Fix search"})
	resident := command.Context{Origin: command.OriginCLI, ActiveThreadID: id}
	if _, err := f.reg.Invoke(t.Context(), resident, "ember.request.add", map[string]string{"id": "m", "title": "Fix search"}); err != nil {
		t.Fatal(err)
	}
	for _, c := range []command.Context{{Origin: command.OriginPage, ActiveThreadID: id}, {Origin: command.OriginCLI, ActiveThreadID: "s-worker"}, {Origin: command.OriginPlugin}} {
		for name, args := range map[string]map[string]string{
			"ember.request.messages": nil, "ember.request.list": nil, "ember.request.show": {"id": "m"},
			"ember.request.add": {"id": "m", "title": "Fix search"}, "ember.request.link": {"id": "m", "item": "foo"},
			"ember.task.add": {"title": "Foo", "request": "m"}, "ember.task.start": {"title": "Foo", "project": "p", "prompt": "Fix", "request": "m"},
		} {
			if _, err := f.reg.Invoke(t.Context(), c, name, args); connect.CodeOf(err) != connect.CodePermissionDenied {
				t.Errorf("%+v %s = %v", c, name, err)
			}
		}
	}
	// This fixture has no thread.new. A bad id must fail before trying to start a worker.
	if _, err := f.reg.Invoke(t.Context(), resident, "ember.task.start", map[string]string{"title": "Foo", "project": "p", "prompt": "Fix", "request": "missing"}); connect.CodeOf(err) != connect.CodeNotFound || !strings.Contains(err.Error(), "no request") {
		t.Fatalf("start: %v", err)
	}
}

func TestEmberRequestStartsWorker(t *testing.T) {
	f := newEmberFixture(t)
	f.invoke(t, "ember.enable", nil)
	id := f.store.Snapshot().Status.ThreadID
	f.threads.PutItems(id, thread.Item{ID: "ask", Kind: thread.KindUserMessage, Text: "Fix search"})
	f.invoke(t, "ember.request.add", map[string]string{"id": "ask", "title": "Fix search"})
	workers := &commandtest.Thread{}
	if err := command.RegisterThreadLifecycle(f.reg, workers, &commandtest.Emitter{}); err != nil {
		t.Fatal(err)
	}
	f.threads.Put(thread.Thread{ID: "s1", Name: "Search"})
	start := f.invoke(t, "ember.task.start", map[string]string{"title": "Search", "project": "p-1", "prompt": "Fix", "request": "ask"}).JSON.(command.EmberStartView)
	detail := f.invoke(t, "ember.request.show", map[string]string{"id": "ask"}).JSON.(command.EmberRequestDetail)
	if len(detail.Tasks) != 1 || detail.Tasks[0].ThreadID != start.ThreadID || !slices.Equal(detail.Request.TaskIDs, []string{start.Task.ID}) {
		t.Fatalf("start = %+v, detail = %+v", start, detail)
	}
	for _, msg := range workers.Requests() {
		if create, ok := msg.(*v1.CreateThreadRequest); ok {
			if create.GetRequestId() != start.Task.ID || !slices.Equal(create.GetLabels(), []string{"ember", start.Task.ID}) {
				t.Fatalf("worker should only carry its task id: %v", create)
			}
			return
		}
	}
	t.Fatal("no worker started")
}
