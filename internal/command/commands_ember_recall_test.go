package command_test

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"connectrpc.com/connect"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func TestEmberRecall(t *testing.T) {
	f := newEmberFixture(t)
	f.invoke(t, "ember.enable", nil)
	id := f.store.Snapshot().Status.ThreadID
	at := time.Date(2026, 10, 20, 23, 59, 0, 0, time.Local)
	later := at.Add(time.Minute)
	f.threads.PutItems(id,
		thread.Item{ID: "a", Kind: thread.KindUserMessage, Text: "Plan the violet rollout", CreatedAt: at},
		thread.Item{ID: "draft", Kind: thread.KindAssistantText, Text: "hidden draft", CreatedAt: at},
		thread.Item{ID: "tool", Kind: thread.KindToolCall, CreatedAt: at},
		thread.Item{ID: "answer", Kind: thread.KindQuestion, CreatedAt: at, UpdatedAt: later, Request: &thread.Request{State: thread.RequestAllowed, Answers: map[string]string{"Which day?": "Friday"}}},
		thread.Item{ID: "why/0", Kind: thread.KindAssistantText, Text: "Because support is staffed.", CreatedAt: later},
		thread.Item{Kind: thread.KindTurnEnd},
		thread.Item{ID: "wake", Kind: thread.KindUserMessage, Origin: thread.OriginWake, Text: "hidden wake", CreatedAt: later},
		thread.Item{ID: "quiet", Kind: thread.KindAssistantText, Text: thread.NothingNew, CreatedAt: later},
		thread.Item{Kind: thread.KindTurnEnd},
		thread.Item{ID: "sent", Kind: thread.KindUserMessage, SentBy: "s-worker", Text: "hidden inter-thread message", CreatedAt: later},
		thread.Item{ID: "queued", Kind: thread.KindUserMessage, Queued: true, Text: "hidden queued message", CreatedAt: later},
		thread.Item{ID: "unanswered", Kind: thread.KindQuestion, Request: &thread.Request{Answers: map[string]string{"Question": "hidden"}}, CreatedAt: later},
		thread.Item{Kind: thread.KindTurnEnd},
		thread.Item{ID: "choice", Kind: thread.KindUserMessage, Text: "Defer the canary because of holidays", CreatedAt: later},
		thread.Item{ID: "b", Kind: thread.KindUserMessage, Text: "Another violet rollout", CreatedAt: later},
		thread.Item{ID: "open", Kind: thread.KindAssistantText, Text: "hidden unfinished", CreatedAt: later},
	)
	f.invoke(t, "ember.request.add", map[string]string{"id": "a", "title": "Rollout"})
	f.invoke(t, "ember.request.link", map[string]string{"id": "a", "item": "choice", "decision": "true"})
	root := f.invoke(t, "ember.task.add", map[string]string{"title": "Deploy", "request": "a"}).JSON.(pageapi.EmberTaskSummary)
	f.threads.Put(thread.Thread{ID: "s-worker", Name: "Pilot", Report: thread.Report{Status: thread.ReportDone, Summary: "Worker claim", At: later}})
	child := f.invoke(t, "ember.task.add", map[string]string{"title": "Notes", "parent": root.ID, "thread": "s-worker"}).JSON.(pageapi.EmberTaskSummary)
	f.invoke(t, "ember.task.done", map[string]string{"id": child.ID, "outcome": "Original release"})
	f.invoke(t, "ember.task.update", map[string]string{"id": child.ID, "state": "doing", "outcome": ""})
	f.invoke(t, "ember.task.done", map[string]string{"id": child.ID, "outcome": "Patched release"})
	f.invoke(t, "ember.memory.add", map[string]string{"kind": "working", "text": "hidden memory"})
	// recall is the records found, a line each: "<day> <time> <kind> [<item>] · request …".
	recall := func(a map[string]string, more bool) []string {
		t.Helper()
		res, err := f.reg.Invoke(t.Context(), command.Context{Origin: command.OriginCLI, ActiveThreadID: id}, "ember.recall", a)
		if err != nil {
			t.Fatal(err)
		}
		if res.Message == "no matching Ember history" {
			return nil
		}
		lines := strings.Split(res.Message, "\n")
		found := len(lines) > 0 && strings.HasPrefix(lines[len(lines)-1], "More matches")
		if found != more {
			t.Fatalf("recall %v: %s", a, res.Message)
		}
		if found {
			lines = lines[:len(lines)-1]
		}
		return lines
	}
	item := func(line string) string { return strings.Fields(line)[3] }
	for _, tc := range []struct{ q, kind, item, request string }{
		{"Rollout HOLIDAYS", "decision", "choice", "a"},
		{"Friday", "answer", "answer", ""},
		{"staffed", "reply", "why/0", ""},
		{"original release", "version", "", "a"},
		{"patched release", "task", "", "a"},
		{"worker claim", "report", "", "a"},
	} {
		label := tc.kind
		if tc.item != "" {
			label += " " + tc.item
		}
		if tc.request != "" {
			label += ` · request ` + tc.request + ` "Rollout"`
		}
		got := recall(map[string]string{"query": tc.q}, false)
		if len(got) != 1 || !strings.HasPrefix(got[0][len("2006-01-02 15:04 "):], label) {
			t.Errorf("%s: %q", tc.q, got)
			continue
		}
		task := " · cf-task://" + child.ID
		if tc.kind == "version" {
			task += " v1"
		}
		if tc.item == "" && !strings.Contains(got[0], task) {
			t.Errorf("missing task reference: %q", got)
		}
	}
	if got := recall(map[string]string{"query": "violet", "limit": "1"}, true); len(got) != 1 || item(got[0]) != "b" || strings.Contains(got[0], "· request") {
		t.Fatalf("ambiguous: %q", got)
	}
	if got := recall(map[string]string{"query": "violet", "limit": "200"}, false); len(got) != 2 {
		t.Fatalf("matches: %q", got)
	}
	if got := recall(map[string]string{"query": "violet", "from": "2026-10-20", "to": "2026-10-20"}, false); len(got) != 1 || item(got[0]) != "a" {
		t.Fatalf("date: %q", got)
	}
	if got := recall(map[string]string{"around": "why/0"}, false); len(got) != 5 || item(got[0]) != "a" || item(got[4]) != "b" || strings.Contains(got[2], "· request") {
		t.Fatalf("around: %q", got)
	}
	if got := recall(map[string]string{"query": "hidden"}, false); len(got) != 0 {
		t.Fatalf("private: %+v", got)
	}
	// The read's refusal, as data.read gives it.
	if _, err := f.reg.Invoke(t.Context(), command.Context{}, "ember.recall", map[string]string{"around": "draft"}); err == nil || !strings.Contains(err.Error(), "no visible Ember chat item draft") {
		t.Errorf("draft: %v", err)
	}
	for _, args := range []map[string]string{{"around": "a", "query": "other"}, {"around": "a", "limit": "1"}, {"to": "yesterday"}, {"limit": "-1"}, {"limit": "0"}, {"limit": "201"}} {
		if _, err := f.reg.Invoke(t.Context(), command.Context{}, "ember.recall", args); !errors.Is(err, command.ErrInvalidArgs) {
			t.Errorf("bad args %v: %v", args, err)
		}
	}
	for _, c := range []command.Context{{Origin: command.OriginCLI, ActiveThreadID: "s-worker"}, {Origin: command.OriginPage, ActiveThreadID: id}, {Origin: command.OriginPlugin}} {
		if _, err := f.reg.Invoke(t.Context(), c, "ember.recall", nil); connect.CodeOf(err) != connect.CodePermissionDenied {
			t.Errorf("private: %v", err)
		}
	}
	if err := os.Chmod(filepath.Join(f.store.Dir(), "versions.sqlite"), 0o644); err != nil {
		t.Fatal(err)
	}
	if res := f.invoke(t, "ember.recall", map[string]string{"query": "violet"}); !strings.Contains(res.Message, "incomplete") || !strings.Contains(res.Message, "Another violet") {
		t.Errorf("lost chat: %s", res.Message)
	}
}
