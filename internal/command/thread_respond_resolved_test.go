package command_test

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

func permItem(id string, st thread.RequestState, decision, message string) thread.Item {
	return thread.Item{ID: "perm-" + id, Kind: thread.KindPermission, Request: &thread.Request{RequestID: id, ToolName: "Edit",
		Description: "README.md", State: st, Decision: decision, Message: message}}
}

func questionItem(id string, st thread.RequestState, answers map[string]string) thread.Item {
	return thread.Item{ID: "q-" + id, Kind: thread.KindQuestion, Request: &thread.Request{RequestID: id, ToolName: "AskUserQuestion",
		InputJSON: `{"questions":[{"question":"Which color?","options":[{"label":"Blue"},{"label":"Red"}]}]}`,
		State:     st, Decision: map[bool]string{true: thread.DecisionAllow}[st == thread.RequestAllowed], Answers: answers}}
}

// thread.respond --request on a request that is no longer pending: the same answer
// again succeeds and says so, another answer or a cancelled request is the command's own
// failure (exit 1) naming what it was, and an id the thread never had stays a usage
// error listing what is pending.
func TestThreadRespondResolvedRequest(t *testing.T) {
	blue := map[string]string{"Which color?": "Blue"}
	other := permItem("r2", thread.RequestPending, "", "")
	other.Request.ToolName, other.Request.Description = "Bash", "ls"
	tests := []struct {
		name    string
		items   []thread.Item
		args    map[string]string
		wantMsg string
		// wantFailed: the command's own failure; wantUsage: a usage error. Either way
		// the error's text is wantMsg.
		wantFailed, wantUsage bool
	}{
		{
			name: "allowed, allow again", items: []thread.Item{permItem("r1", thread.RequestAllowed, thread.DecisionAllow, "")},
			args:    map[string]string{"request": "r1", "decision": "allow"},
			wantMsg: "Edit README.md: already allowed (allow); nothing pending",
		},
		{
			name: "allowed for the session, allow", items: []thread.Item{permItem("r1", thread.RequestAllowed, thread.DecisionAllowForSession, "")},
			args:    map[string]string{"request": "r1", "decision": "allow"},
			wantMsg: "Edit README.md: already allowed (allow_session); nothing pending",
		},
		{
			name: "allowed, allow-session does not claim the rule", items: []thread.Item{permItem("r1", thread.RequestAllowed, thread.DecisionAllow, "")},
			args:    map[string]string{"request": "r1", "decision": "allow-session"},
			wantMsg: "Edit README.md: already allowed, not for the session (its rule was not kept); nothing pending",
		},
		{
			name: "denied, deny again, names what is still pending", items: []thread.Item{permItem("r1", thread.RequestDenied, thread.DecisionDeny, "not now"), other},
			args:    map[string]string{"request": "r1", "decision": "deny"},
			wantMsg: "Edit README.md: already denied: not now; 1 more pending: permission: Bash ls (request r2)",
		},
		{
			name: "allowed, deny", items: []thread.Item{permItem("r1", thread.RequestAllowed, thread.DecisionAllow, "")},
			args:       map[string]string{"request": "r1", "decision": "deny"},
			wantFailed: true, wantMsg: "request r1 (Edit README.md) was already allowed (allow); it cannot be changed",
		},
		{
			name: "denied, allow", items: []thread.Item{permItem("r1", thread.RequestDenied, thread.DecisionDeny, "not now")},
			args:       map[string]string{"request": "r1", "decision": "allow"},
			wantFailed: true, wantMsg: "request r1 (Edit README.md) was already denied: not now; it cannot be changed",
		},
		{
			name: "cancelled", items: []thread.Item{permItem("r1", thread.RequestCancelled, "", "withdrawn by Claude")},
			args:       map[string]string{"request": "r1", "decision": "allow"},
			wantFailed: true, wantMsg: "request r1 (Edit README.md) was cancelled (withdrawn by Claude); it can no longer be answered",
		},
		{
			name: "cancelled, deny", items: []thread.Item{permItem("r1", thread.RequestCancelled, "", "the thread was closed")},
			args:       map[string]string{"request": "r1", "decision": "deny"},
			wantFailed: true, wantMsg: "request r1 (Edit README.md) was cancelled (the thread was closed); it can no longer be answered",
		},
		{
			name: "question answered, same answer", items: []thread.Item{questionItem("q1", thread.RequestAllowed, blue)},
			args:    map[string]string{"request": "q1", "answer": "Blue"},
			wantMsg: `already answered "Which color?": Blue; nothing pending`,
		},
		{
			name: "question answered, same answer as JSON", items: []thread.Item{questionItem("q1", thread.RequestAllowed, blue)},
			args:    map[string]string{"request": "q1", "answer": `{"Which color?": "Blue"}`},
			wantMsg: `already answered "Which color?": Blue; nothing pending`,
		},
		{
			name: "question answered, another answer", items: []thread.Item{questionItem("q1", thread.RequestAllowed, blue)},
			args:       map[string]string{"request": "q1", "answer": "Red"},
			wantFailed: true, wantMsg: `request q1 (Which color?) was already answered "Which color?": Blue; it cannot be changed`,
		},
		{
			name: "question answered, no answer given", items: []thread.Item{questionItem("q1", thread.RequestAllowed, blue)},
			args:       map[string]string{"request": "q1", "decision": "allow"},
			wantFailed: true, wantMsg: `request q1 (Which color?) was already answered "Which color?": Blue; it cannot be changed`,
		},
		{
			name: "question answered, deny", items: []thread.Item{questionItem("q1", thread.RequestAllowed, blue)},
			args:       map[string]string{"request": "q1", "decision": "deny"},
			wantFailed: true, wantMsg: `request q1 (Which color?) was already answered "Which color?": Blue; it cannot be changed`,
		},
		{
			name: "question skipped, deny again", items: []thread.Item{questionItem("q1", thread.RequestDenied, nil)},
			args:    map[string]string{"request": "q1", "decision": "deny"},
			wantMsg: "Which color?: already denied; nothing pending",
		},
		{
			name: "no such request, others pending", items: []thread.Item{other, questionItem("q2", thread.RequestPending, nil)},
			args:      map[string]string{"request": "r9", "decision": "allow"},
			wantUsage: true, wantMsg: "thread s1 has no request r9; pending: r2, q2",
		},
		{
			name: "no such request, nothing pending", items: []thread.Item{permItem("r1", thread.RequestAllowed, thread.DecisionAllow, "")},
			args:      map[string]string{"request": "r9", "decision": "allow"},
			wantUsage: true, wantMsg: "thread s1 has no request r9; nothing is pending",
		},
		{
			name: "no request given, nothing pending", items: []thread.Item{permItem("r1", thread.RequestAllowed, thread.DecisionAllow, "")},
			args:       map[string]string{},
			wantFailed: true, wantMsg: "thread s1 has no pending request",
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			reg, fake := newThreadRegistry(t)
			fake.PutItems("s1", tt.items...)
			tt.args["thread"] = "s1"
			res, err := reg.Invoke(context.Background(), command.Context{}, "thread.respond", tt.args)
			if calls := fake.Calls(); len(calls) > 0 {
				t.Errorf("answered a resolved request: %q", calls)
			}
			switch {
			case tt.wantFailed || tt.wantUsage:
				if err == nil {
					t.Fatalf("succeeded: %q", res.Message)
				}
				if command.IsFailed(err) != tt.wantFailed || errors.Is(err, command.ErrInvalidArgs) != tt.wantUsage {
					t.Errorf("err %v: failed %v usage %v, want %v %v", err, command.IsFailed(err), errors.Is(err, command.ErrInvalidArgs), tt.wantFailed, tt.wantUsage)
				}
				if !strings.HasSuffix(err.Error(), tt.wantMsg) {
					t.Errorf("err %q, want %q", err, tt.wantMsg)
				}
			case err != nil:
				t.Fatal(err)
			case res.Message != tt.wantMsg:
				t.Errorf("message %q, want %q", res.Message, tt.wantMsg)
			}
		})
	}
}

// A request answered or cancelled between thread.respond's read and its answer: the
// store's "no longer pending" makes the verb read again and answer as it would have.
func TestThreadRespondResolvedBetweenReadAndAnswer(t *testing.T) {
	tests := []struct {
		name       string
		resolved   thread.Item
		args       map[string]string
		wantMsg    string
		wantFailed bool
	}{
		{
			name: "allowed by another", resolved: permItem("r1", thread.RequestAllowed, thread.DecisionAllow, ""),
			args: map[string]string{"decision": "allow"}, wantMsg: "Edit README.md: already allowed (allow); nothing pending",
		},
		{
			name: "denied by another", resolved: permItem("r1", thread.RequestDenied, thread.DecisionDeny, ""),
			args: map[string]string{"request": "r1", "decision": "allow"}, wantFailed: true,
			wantMsg: "request r1 (Edit README.md) was already denied; it cannot be changed",
		},
		{
			name: "withdrawn by Claude", resolved: permItem("r1", thread.RequestCancelled, "", "withdrawn by Claude"),
			args: map[string]string{"request": "r1", "decision": "allow"}, wantFailed: true,
			wantMsg: "request r1 (Edit README.md) was cancelled (withdrawn by Claude); it can no longer be answered",
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			reg, fake := newThreadRegistry(t)
			fake.PutItems("s1", permItem("r1", thread.RequestPending, "", ""))
			fake.BeforeRespond = func() { fake.PutItems("s1", tt.resolved) }
			tt.args["thread"] = "s1"
			res, err := reg.Invoke(context.Background(), command.Context{}, "thread.respond", tt.args)
			if calls := fake.Calls(); strings.Join(calls, "|") != "Respond s1 r1 allow" {
				t.Errorf("calls %q", calls)
			}
			switch {
			case tt.wantFailed:
				if !command.IsFailed(err) || !strings.HasSuffix(err.Error(), tt.wantMsg) {
					t.Errorf("err %v, want the command's failure %q", err, tt.wantMsg)
				}
			case err != nil:
				t.Fatal(err)
			case res.Message != tt.wantMsg:
				t.Errorf("message %q, want %q", res.Message, tt.wantMsg)
			}
		})
	}
}
