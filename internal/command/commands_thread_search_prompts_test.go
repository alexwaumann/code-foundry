package command_test

import (
	"context"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"slices"
	"strings"
	"testing"
	"time"

	"google.golang.org/protobuf/types/known/timestamppb"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
)

// thread.search --role user lists the prompts the user sent, the projects' or every thread's,
// one line per prompt. It asks for one more than the limit, as the read does, to know whether
// there are more. One thread's prompts are thread.read --kinds user-message.
func TestThreadSearchPrompts(t *testing.T) {
	projectScope := v1.PromptScope_PROMPT_SCOPE_PROJECT
	all := v1.PromptScope_PROMPT_SCOPE_ALL
	tests := []struct {
		name    string
		ctx     command.Context
		args    map[string]string
		wantReq *v1.ListPromptsRequest
		wantErr string
	}{
		{name: "inside a thread: every thread, as the read", ctx: command.Context{ActiveThreadID: "s1"},
			args: map[string]string{"role": "user"}, wantReq: &v1.ListPromptsRequest{Scope: all, Limit: 51}},
		{name: "outside a thread: every thread", args: map[string]string{"role": "user"}, wantReq: &v1.ListPromptsRequest{Scope: all, Limit: 51}},
		{name: "a query and a limit", args: map[string]string{"role": "user", "query": " fix ", "limit": "5"},
			wantReq: &v1.ListPromptsRequest{Scope: all, Query: "fix", Limit: 6}},
		{name: "projects", ctx: command.Context{ActiveThreadID: "s1"},
			args: map[string]string{"role": "user", "projects": "web, api"}, wantReq: &v1.ListPromptsRequest{Scope: projectScope, ProjectIds: []string{"web", "api"}, Limit: 51}},
		{name: "one thread, not the caller's", ctx: command.Context{ActiveThreadID: "s1"},
			args: map[string]string{"role": "user", "thread": "s2"}, wantReq: &v1.ListPromptsRequest{Scope: v1.PromptScope_PROMPT_SCOPE_THREAD, ThreadId: "s2", Limit: 51}},
		{name: "one thread, if it is in the projects", args: map[string]string{"role": "user", "thread": "s2", "projects": "web"},
			wantReq: &v1.ListPromptsRequest{Scope: projectScope, ThreadId: "s2", ProjectIds: []string{"web"}, Limit: 51}},
		{name: "threads without a project", args: map[string]string{"role": "user", "no-project": "true"}, wantReq: &v1.ListPromptsRequest{Scope: projectScope, Limit: 51}},
		{name: "whole, at most 50", args: map[string]string{"role": "user", "full": "true"}, wantReq: &v1.ListPromptsRequest{Scope: all, Limit: 51}},
		{name: "whole, over the cap", args: map[string]string{"role": "user", "full": "true", "limit": "51"}, wantErr: "limit must be 1 to 50"},
		{name: "no project and projects", args: map[string]string{"role": "user", "no-project": "true", "projects": "web"}, wantErr: "not with --projects"},
		{name: "a thread without role user", args: map[string]string{"query": "fix", "thread": "s2"}, wantErr: "thread goes with --role user"},
		{name: "what a search of messages takes", args: map[string]string{"role": "user", "per-thread": "2"}, wantErr: "per-thread does not go with it"},
		{name: "a limit over the cap", args: map[string]string{"role": "user", "limit": "201"}, wantErr: "limit must be 1 to 200"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			reg, b, _ := newLifecycleRegistry(t)
			b.Current = &v1.Thread{Id: "s1"}
			res, err := reg.Invoke(context.Background(), tt.ctx, "thread.search", tt.args)
			if tt.wantErr != "" {
				if err == nil || !strings.Contains(err.Error(), tt.wantErr) {
					t.Fatalf("err = %v, want %q", err, tt.wantErr)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if res.Message != "no prompts" {
				t.Errorf("message %q", res.Message)
			}
			if got := b.Requests(); !slices.EqualFunc(got, []any{tt.wantReq}, commandtest.Equal) {
				t.Errorf("requests = %v, want %v", got, tt.wantReq)
			}
		})
	}
}

func TestFormatPrompts(t *testing.T) {
	now := time.Date(2026, 10, 28, 12, 0, 0, 0, time.UTC)
	got := command.FormatPrompts([]*v1.SentPrompt{
		{ThreadId: "s-1", ThreadName: "Fix resize race", Text: "fix the\n  resize race", SentAt: timestamppb.New(now.Add(-5 * time.Minute))},
		{ThreadId: "s-22", Text: strings.Repeat("x", 120), SentAt: timestamppb.New(now.Add(-3 * time.Hour))},
	}, now)
	want := "5m  s-1   Fix resize race  fix the resize race\n" +
		"3h  s-22  (unnamed)        " + strings.Repeat("x", 99) + "…"
	if got != want {
		t.Errorf("got:\n%s\nwant:\n%s", got, want)
	}
}
