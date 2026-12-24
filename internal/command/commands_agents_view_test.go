package command_test

import (
	"context"
	"errors"
	"strings"
	"testing"

	"connectrpc.com/connect"

	"github.com/alexwaumann/code-foundry/internal/api"
	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/internal/store/layout/layouttest"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/internal/store/thread/threadtest"
)

// thread.open --agent opens the thread and shows one of its
// subagent runs, named by its id or its start.
func TestThreadAgentOpen(t *testing.T) {
	b := bus.New()
	fake := threadtest.New(b)
	reg := newRegistry()
	emit := &commandtest.Emitter{Delivered: 1, OpenWindows: 1}
	store := layouttest.New(nil)
	store.Put(seeded())
	if err := command.RegisterLayout(reg, command.LayoutDeps{Layout: store, Thread: api.NewThread(fake, b), Emitter: emit}); err != nil {
		t.Fatal(err)
	}
	fake.Put(thread.Thread{ID: "s1", Name: "fix", State: thread.StateConnected})
	fake.PutAgents("s1",
		thread.AgentRun{ID: "a7f30c1d", ToolUseID: "toolu_1", Description: "PR 1", SpawnDepth: 1, Status: thread.AgentRunning},
		thread.AgentRun{ID: "a7f39e02", ToolUseID: "toolu_2", Description: "PR 2", SpawnDepth: 1, Status: thread.AgentDone},
		thread.AgentRun{ID: "b1c2", ToolUseID: "toolu_3", ParentID: "a7f30c1d", Description: "Review", SpawnDepth: 2, Status: thread.AgentRunning},
	)
	tests := []struct {
		name    string
		run     string
		want    string
		errCode connect.Code
	}{
		{name: "exact", run: "a7f30c1d", want: "a7f30c1d"},
		{name: "unique start", run: "a7f39", want: "a7f39e02"},
		{name: "ambiguous start", run: "a7f3", errCode: connect.CodeInvalidArgument},
		{name: "unknown", run: "zz", errCode: connect.CodeNotFound},
		{name: "nested run", run: "b1c2", errCode: connect.CodeFailedPrecondition},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			before := len(emit.Intents())
			res, err := reg.Invoke(context.Background(), command.Context{}, "thread.open", map[string]string{"thread": "s1", "agent": tt.run})
			if tt.errCode != 0 {
				var ce *connect.Error
				if !errors.As(err, &ce) || ce.Code() != tt.errCode {
					t.Fatalf("err = %v, want code %v", err, tt.errCode)
				}
				if len(emit.Intents()) != before {
					t.Errorf("emitted on error")
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if !strings.Contains(res.Message, "; showing subagent run "+tt.want) {
				t.Errorf("message = %q", res.Message)
			}
			got := emit.Intents()
			if len(got) != before+1 {
				t.Fatalf("intents = %v", got)
			}
			show := got[len(got)-1].GetShowAgentRun()
			if show.GetThreadId() != "s1" || show.GetRunId() != tt.want {
				t.Errorf("intent = %v, want s1/%s", show, tt.want)
			}
		})
	}
	_, err := reg.Invoke(context.Background(), command.Context{}, "thread.open", map[string]string{"thread": "nope", "agent": "a7f30c1d"})
	var ce *connect.Error
	if !errors.As(err, &ce) || ce.Code() != connect.CodeNotFound {
		t.Errorf("unknown thread: %v", err)
	}
}
