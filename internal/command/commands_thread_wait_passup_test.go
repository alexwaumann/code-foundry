package command_test

import (
	"context"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

// A lead waiting on its worker reads, under each pending request, how to pass it up; a
// thread waiting on one it did not create does not.
func TestThreadWaitPassUpHints(t *testing.T) {
	const permHint = "If your answer is refused, or the call is not yours to make, pass it up to the user: code-foundry thread pass-up s1 --request r1"
	const askHint = "Pass it up (code-foundry thread pass-up s1)"
	permission := thread.Item{ID: "p-r1", Kind: thread.KindPermission, Request: &thread.Request{
		RequestID: "r1", ToolName: "Bash", Description: "touch x", InputJSON: `{"command":"touch x"}`, State: thread.RequestPending}}
	asks := thread.Item{ID: "q-r2", Kind: thread.KindQuestion, Request: &thread.Request{
		RequestID: "r2", ToolName: "AskUserQuestion", InputJSON: `{"questions":[{"question":"Which?","options":[{"label":"A"}]}]}`, State: thread.RequestPending}}
	tests := []struct {
		name      string
		caller    string
		reason    string
		items     []thread.Item
		has, lack []string
	}{
		{"a permission prompt, to its lead", "s-lead", "permission: Bash touch x", []thread.Item{permission}, []string{permHint}, []string{askHint}},
		{"a permission prompt and a question, to its lead", "s-lead", "permission: Bash touch x", []thread.Item{permission, asks}, []string{permHint, askHint}, nil},
		{"a permission prompt, to another thread", "s-other", "permission: Bash touch x", []thread.Item{permission}, nil, []string{"pass-up"}},
		{"a permission prompt, to the user", "", "permission: Bash touch x", []thread.Item{permission}, nil, []string{"pass-up"}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			reg, fake := newThreadRegistry(t)
			fake.Put(thread.Thread{ID: "s1", Name: "fix", CreatedBy: "s-lead", State: thread.StateConnected, Status: thread.StatusNeedsAttention, StatusReason: tt.reason})
			fake.PutItems("s1", tt.items...)
			res, err := reg.Invoke(context.Background(), command.Context{ActiveThreadID: tt.caller}, "thread.wait", map[string]string{"id": "s1"})
			if err != nil {
				t.Fatal(err)
			}
			for _, s := range tt.has {
				if !strings.Contains(res.Message, s) {
					t.Errorf("lacks %q:\n%s", s, res.Message)
				}
			}
			for _, s := range tt.lack {
				if strings.Contains(res.Message, s) {
					t.Errorf("has %q:\n%s", s, res.Message)
				}
			}
		})
	}
}
