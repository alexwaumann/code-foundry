package api

import (
	"context"
	"slices"
	"testing"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

// Snooze with an event goes to SnoozeUntilEvent and comes back with what it waits on; the
// thread carries why a past one ended.
func TestThreadSnoozeEvent(t *testing.T) {
	now := time.Date(2026, 11, 19, 9, 0, 0, 0, time.UTC)
	tests := []struct {
		name     string
		req      command.SnoozeThreadParams
		wantCode connect.Code
		wantCall string
		want     *v1.ThreadSnoozeEvent
	}{
		{name: "pull request", req: command.SnoozeThreadParams{ID: "s-1", Event: &v1.SnoozeEvent{PullRequest: "acme/web#812", Condition: "merged"}},
			wantCall: "SnoozeUntilEvent s-1 acme/web#812 merged",
			want:     &v1.ThreadSnoozeEvent{Kind: "pr", Target: "acme/web#812", Condition: "merged", Label: "#812 merged", WaitingFor: "#812 is merged"}},
		{name: "a condition that is kept with another spelling", req: command.SnoozeThreadParams{ID: "s-1", Event: &v1.SnoozeEvent{PullRequest: "acme/web#812", Condition: "checks-done"}},
			wantCall: "SnoozeUntilEvent s-1 acme/web#812 checks_done",
			want:     &v1.ThreadSnoozeEvent{Kind: "pr", Target: "acme/web#812", Condition: "checks-done", Label: "#812 checks", WaitingFor: "checks finish on #812"}},
		{name: "plugin", req: command.SnoozeThreadParams{ID: "s-1", Event: &v1.SnoozeEvent{Plugin: "hello/tick", Args: map[string]string{"every": "1h"}}},
			wantCall: "SnoozeUntilEvent s-1 hello/tick fired",
			want: &v1.ThreadSnoozeEvent{Kind: "plugin", Target: "hello/tick", Condition: "fired", Args: map[string]string{"every": "1h"},
				Label: "tick", WaitingFor: "tick (hello)"}},
		{name: "a thread asking it of itself", req: command.SnoozeThreadParams{ID: "s-1", ByThreadID: "s-1", Event: &v1.SnoozeEvent{PullRequest: "#812"}},
			wantCall: "SnoozeUntilEvent s-1 #812 checks_done"},
		{name: "with until", req: command.SnoozeThreadParams{ID: "s-1", Until: now.Add(time.Hour), Event: &v1.SnoozeEvent{PullRequest: "#1"}},
			wantCode: connect.CodeInvalidArgument},
		{name: "with save", req: command.SnoozeThreadParams{ID: "s-1", Save: true, Event: &v1.SnoozeEvent{PullRequest: "#1"}}, wantCode: connect.CodeInvalidArgument},
		{name: "neither", req: command.SnoozeThreadParams{ID: "s-1", Event: &v1.SnoozeEvent{}}, wantCode: connect.CodeInvalidArgument,
			wantCall: "SnoozeUntilEvent s-1  checks_done"},
		{name: "unknown thread", req: command.SnoozeThreadParams{ID: "nope", Event: &v1.SnoozeEvent{PullRequest: "#1"}}, wantCode: connect.CodeNotFound,
			wantCall: "SnoozeUntilEvent nope #1 checks_done"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			fake, h, _ := newThreadServer(t)
			fake.Now = func() time.Time { return now }
			fake.Put(thread.Thread{ID: "s-1", State: thread.StateConnected, CreatedAt: now})
			res, err := h.Snooze(context.Background(), tt.req)
			if connect.CodeOf(err) != tt.wantCode && (tt.wantCode != 0 || err != nil) {
				t.Fatalf("Snooze = %v, want code %v", err, tt.wantCode)
			}
			if tt.wantCall != "" && !slices.Contains(fake.Calls(), tt.wantCall) {
				t.Errorf("calls = %q, want %q", fake.Calls(), tt.wantCall)
			}
			if err != nil || tt.want == nil {
				return
			}
			s := res.Thread
			ev := s.GetSnoozeEvent()
			if s.GetSavedAt() == nil || ev.GetKind() != tt.want.Kind || ev.GetTarget() != tt.want.Target || ev.GetCondition() != tt.want.Condition ||
				ev.GetLabel() != tt.want.Label || ev.GetWaitingFor() != tt.want.WaitingFor || !ev.GetSince().AsTime().Equal(now) ||
				len(ev.GetArgs()) != len(tt.want.Args) {
				t.Errorf("thread = saved %v, event %v; want %v", s.GetSavedAt(), ev, tt.want)
			}
		})
	}
}
