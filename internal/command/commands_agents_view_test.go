package command_test

import (
	"context"
	"errors"
	"testing"

	"connectrpc.com/connect"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

func TestThreadAgentOpen(t *testing.T) {
	reg, fake, emit := newAgentsRegistry(t)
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
			res, err := reg.Invoke(context.Background(), command.Context{}, "thread.agent.open", map[string]string{"id": "s1", "run": tt.run})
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
			if res.Message != "windows=1" || res.JSON != (command.EmitResult{Windows: 1, Receivers: 1}) {
				t.Errorf("result = %+v", res)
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
	_, err := reg.Invoke(context.Background(), command.Context{}, "thread.agent.open", map[string]string{"id": "nope", "run": "a7f30c1d"})
	var ce *connect.Error
	if !errors.As(err, &ce) || ce.Code() != connect.CodeNotFound {
		t.Errorf("unknown thread: %v", err)
	}
}
