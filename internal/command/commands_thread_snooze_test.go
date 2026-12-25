package command_test

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
)

func TestThreadSnooze(t *testing.T) {
	connected := v1.ThreadState_THREAD_STATE_CONNECTED
	live := func(status v1.ThreadStatus, reason string) *v1.Thread {
		return &v1.Thread{Name: "drv", State: connected, Status: status, StatusReason: reason}
	}
	idle := live(v1.ThreadStatus_THREAD_STATUS_IDLE, "at prompt")
	busy := live(v1.ThreadStatus_THREAD_STATUS_BUSY, "working")
	far := time.Date(2099, time.January, 2, 15, 4, 0, 0, time.UTC)
	farMsg := "snoozed thread drv (s5) until " + far.In(time.Local).Format("Mon Jan 2 2006 3:04 PM")
	snoozeFar := command.SnoozeThreadParams{ID: "s5", Until: far}
	now := time.Now() // the default snooze without a setting: tomorrow at 9:00 AM
	tomorrow := time.Date(now.Year(), now.Month(), now.Day()+1, 9, 0, 0, 0, time.Local)

	tests := []struct {
		name       string
		ctx        command.Context
		args       map[string]string
		current    *v1.Thread
		confirmed  bool
		backendErr error
		wantErr    error
		wantCode   connect.Code
		wantAsk    string // the confirmation asked for; "" when it ran
		wantMsg    string
		wantReqs   []any // nil: not checked
		// wantUntil, when set, is checked against the Snooze request's until (within a
		// second, for durations from now).
		wantUntil time.Duration
	}{
		{name: "an idle thread snoozes without asking", ctx: command.Context{ActiveThreadID: "s5"}, args: map[string]string{"at": "2099-01-02T15:04:00Z"},
			current: idle, wantMsg: farMsg, wantReqs: []any{command.SnoozeThreadParams{ID: "s5", Until: far, ByThreadID: "s5"}}},
		{name: "a duration is from now", args: map[string]string{"thread": "s5", "at": "90m"},
			current: idle, wantUntil: 90 * time.Minute},
		{name: "a finished turn snoozes without asking", args: map[string]string{"thread": "s5", "at": "2099-01-02T15:04:00Z"},
			current: live(v1.ThreadStatus_THREAD_STATUS_NEEDS_ATTENTION, "finished"), wantMsg: farMsg},
		{name: "a disconnected thread snoozes without asking", args: map[string]string{"thread": "s5", "at": "2099-01-02T15:04:00Z"},
			current: &v1.Thread{Name: "drv", State: v1.ThreadState_THREAD_STATE_DISCONNECTED, Status: v1.ThreadStatus_THREAD_STATUS_ERROR, StatusReason: "interrupted"},
			wantMsg: farMsg},
		// A snooze cuts nothing off: never a question.
		{name: "a working thread snoozes without asking", args: map[string]string{"thread": "s5", "at": "2099-01-02T15:04:00Z"}, current: busy,
			wantMsg: farMsg, wantReqs: []any{snoozeFar}},
		{name: "a starting thread snoozes without asking", args: map[string]string{"thread": "s5", "at": "2099-01-02T15:04:00Z"},
			current: &v1.Thread{Name: "drv", State: v1.ThreadState_THREAD_STATE_STARTING}, wantMsg: farMsg, wantReqs: []any{snoozeFar}},
		{name: "a pending permission snoozes without asking", args: map[string]string{"thread": "s5", "at": "2099-01-02T15:04:00Z"},
			current: live(v1.ThreadStatus_THREAD_STATUS_NEEDS_ATTENTION, "permission: Bash rm -rf x"), wantMsg: farMsg, wantReqs: []any{snoozeFar}},
		{name: "a pending question snoozes without asking", args: map[string]string{"thread": "s5", "at": "2099-01-02T15:04:00Z"},
			current: live(v1.ThreadStatus_THREAD_STATUS_NEEDS_ATTENTION, "question: Which one?"), wantMsg: farMsg, wantReqs: []any{snoozeFar}},
		{name: "background agents snooze without asking", args: map[string]string{"thread": "s5", "at": "2099-01-02T15:04:00Z"},
			current: &v1.Thread{Name: "drv", State: connected, Status: v1.ThreadStatus_THREAD_STATUS_IDLE, BackgroundAgentsRunning: 2, BackgroundShellsRunning: 1},
			wantMsg: farMsg, wantReqs: []any{snoozeFar}},
		{name: "save puts an idle thread away without asking", args: map[string]string{"thread": "s5", "save": "true"},
			current: idle, wantMsg: "saved thread drv (s5) for later", wantReqs: []any{command.SnoozeThreadParams{ID: "s5", Save: true}}},
		{name: "save does not ask while Claude works", args: map[string]string{"thread": "s5", "save": "true"}, current: busy,
			wantMsg: "saved thread drv (s5) for later", wantReqs: []any{command.SnoozeThreadParams{ID: "s5", Save: true}}},
		{name: "save does not ask while Claude waits on an answer", args: map[string]string{"thread": "s5", "save": "true"},
			current: live(v1.ThreadStatus_THREAD_STATUS_NEEDS_ATTENTION, "question: Which one?"),
			wantMsg: "saved thread drv (s5) for later", wantReqs: []any{command.SnoozeThreadParams{ID: "s5", Save: true}}},
		{name: "save and until together", args: map[string]string{"thread": "s5", "save": "true", "at": "1h"}, current: busy,
			wantErr: command.ErrInvalidArgs, wantReqs: []any{}},
		{name: "no time is the default snooze", args: map[string]string{"thread": "s5"}, current: busy,
			wantReqs: []any{command.SnoozeThreadParams{ID: "s5", Until: tomorrow}}},
		{name: "an unparsable until fails without asking", args: map[string]string{"thread": "s5", "at": "soon"}, current: busy,
			wantErr: command.ErrInvalidArgs, wantReqs: []any{}},
		{name: "a past until fails without asking", args: map[string]string{"thread": "s5", "at": "2001-01-01"}, current: busy,
			wantErr: command.ErrInvalidArgs, wantReqs: []any{}},
		// Until an event.
		{name: "until a pull request event", args: map[string]string{"thread": "s5", "number": "812", "until": "merged"}, current: busy,
			wantMsg:  "snoozed thread drv (s5) until merged on #812",
			wantReqs: []any{command.SnoozeThreadParams{ID: "s5", Event: &v1.SnoozeEvent{PullRequest: "#812", Condition: "merged"}}}},
		{name: "until checks finish by default", args: map[string]string{"thread": "s5", "repo": "acme/web", "number": "812"}, current: idle,
			wantReqs: []any{command.SnoozeThreadParams{ID: "s5", Event: &v1.SnoozeEvent{PullRequest: "acme/web#812"}}}},
		{name: "a thread snoozing itself until an event", ctx: command.Context{ActiveThreadID: "s5"}, args: map[string]string{"number": "812", "until": "checks-done"},
			current: busy, wantReqs: []any{command.SnoozeThreadParams{ID: "s5", ByThreadID: "s5", Event: &v1.SnoozeEvent{PullRequest: "#812", Condition: "checks-done"}}}},
		{name: "until a plugin's wake source", args: map[string]string{"thread": "s5", "plugin": "hello/tick", "arg": "every=1h\nn=2"}, current: idle,
			wantReqs: []any{command.SnoozeThreadParams{ID: "s5", Event: &v1.SnoozeEvent{Plugin: "hello/tick", Args: map[string]string{"every": "1h", "n": "2"}}}}},
		{name: "an event and a time", args: map[string]string{"thread": "s5", "number": "1", "at": "1h"}, current: idle,
			wantErr: command.ErrInvalidArgs, wantReqs: []any{}},
		{name: "an event and save", args: map[string]string{"thread": "s5", "plugin": "a/b", "save": "true"}, current: idle,
			wantErr: command.ErrInvalidArgs, wantReqs: []any{}},
		{name: "two events", args: map[string]string{"thread": "s5", "plugin": "a/b", "number": "1"}, current: idle,
			wantErr: command.ErrInvalidArgs, wantReqs: []any{}},
		{name: "on without a pull request", args: map[string]string{"thread": "s5", "until": "merged", "at": "1h"}, current: idle,
			wantErr: command.ErrInvalidArgs, wantReqs: []any{}},
		{name: "arg without a plugin", args: map[string]string{"thread": "s5", "arg": "a=b", "number": "1"}, current: idle,
			wantErr: command.ErrInvalidArgs, wantReqs: []any{}},
		{name: "missing a thread", args: map[string]string{"at": "1h"}, wantErr: command.ErrInvalidArgs},
		{name: "an unknown thread fails in Run, not with a confirmation", args: map[string]string{"thread": "s5", "at": "1h"},
			backendErr: connect.NewError(connect.CodeNotFound, errors.New("nope")), wantCode: connect.CodeNotFound},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			reg, b, _ := newLifecycleRegistry(t)
			b.Current, b.Err = tt.current, tt.backendErr
			before := time.Now()
			res, err := reg.Invoke(context.Background(), tt.ctx, "thread.snooze", tt.args, command.Confirmed(tt.confirmed))
			switch {
			case tt.wantCode != 0:
				if connect.CodeOf(err) != tt.wantCode {
					t.Fatalf("err = %v, want code %v", err, tt.wantCode)
				}
			case tt.wantErr != nil:
				if !errors.Is(err, tt.wantErr) {
					t.Fatalf("err = %v, want %v", err, tt.wantErr)
				}
			case tt.wantAsk != "":
				var ce *command.ConfirmError
				if !errors.As(err, &ce) || ce.Message != tt.wantAsk || ce.Title != "Snooze or Unsnooze Thread" {
					t.Fatalf("err = %v, want the confirmation %q", err, tt.wantAsk)
				}
			case err != nil:
				t.Fatal(err)
			}
			if tt.wantMsg != "" && res.Message != tt.wantMsg {
				t.Errorf("message = %q, want %q", res.Message, tt.wantMsg)
			}
			got := b.Requests()
			if tt.wantReqs != nil && !slices.EqualFunc(got, tt.wantReqs, commandtest.Equal) {
				t.Errorf("requests = %v, want %v", got, tt.wantReqs)
			}
			snoozes := slices.DeleteFunc(slices.Clone(got), func(m any) bool { _, ok := m.(command.SnoozeThreadParams); return !ok })
			if tt.wantAsk != "" && len(snoozes) > 0 {
				t.Error("snoozed without the confirmation")
			}
			if tt.wantUntil != 0 {
				if len(snoozes) != 1 {
					t.Fatalf("snooze requests = %v", snoozes)
				}
				until := snoozes[0].(command.SnoozeThreadParams).Until
				if until.Before(before.Add(tt.wantUntil)) || until.After(time.Now().Add(tt.wantUntil)) {
					t.Errorf("until = %v, want now + %v", until, tt.wantUntil)
				}
				if !strings.HasPrefix(res.Message, "snoozed thread drv (s5) until ") {
					t.Errorf("message = %q", res.Message)
				}
			}
		})
	}
}

// A snooze cuts nothing off, so thread.snooze has no confirmation of any
// kind.
func TestThreadSnoozeNeverConfirms(t *testing.T) {
	reg, _, _ := newLifecycleRegistry(t)
	c, ok := reg.Get("thread.snooze")
	if !ok || c.Confirm != "" || c.ConfirmIf != nil || c.DynamicConfirm != nil || c.Category != "Thread" {
		t.Fatalf("thread.snooze = %+v", c)
	}
}

// thread.snooze-options: each event with the thread.snooze flags that pick it, and the
// daemon's answer as its JSON. It is the window's, for its Until menu.
func TestThreadSnoozeOptions(t *testing.T) {
	reg, b, _ := newLifecycleRegistry(t)
	res, err := reg.Invoke(context.Background(), command.Context{Window: true, ActiveView: "thread"}, "thread.snooze-options", map[string]string{"thread": "s5"})
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(res.Message, "nothing to snooze until") {
		t.Errorf("empty = %q", res.Message)
	}
	b.Events = &v1.SnoozeEventsResponse{
		PullRequests: []*v1.SnoozePullRequestEvents{{Target: "acme/web#812", Number: 812, Title: "Fix login", Conditions: []string{"checks-done", "merged"}}},
		Plugins:      []*v1.SnoozePluginEvent{{Target: "hello/tick", Title: "Tick", PluginName: "Hello", Args: map[string]string{"every": "10s", "a": "b"}}},
	}
	res, err = reg.Invoke(context.Background(), command.Context{Window: true, ActiveView: "thread"}, "thread.snooze-options", map[string]string{"thread": "s5"})
	if err != nil {
		t.Fatal(err)
	}
	want := "#812 Fix login\n  --repo acme/web --number 812 --until checks-done\n  --repo acme/web --number 812 --until merged\n" +
		"Tick (Hello): --plugin hello/tick --arg a=b --arg every=10s"
	if res.Message != want {
		t.Errorf("message =\n%s\nwant\n%s", res.Message, want)
	}
	if got := b.Requests(); !slices.EqualFunc(got, []any{commandtest.SnoozeEvents{ID: "s5"}, commandtest.SnoozeEvents{ID: "s5"}}, commandtest.Equal) {
		t.Errorf("requests = %v", got)
	}
}
