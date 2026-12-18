package command_test

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"testing"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
)

// changingThread answers each call with another value: "answer 1", then "answer 2". A command
// that asked twice, once for its text and once for its --json, would show two answers.
type changingThread struct {
	commandtest.Thread
	asked int
}

func (s *changingThread) next() string {
	s.asked++
	return fmt.Sprintf("answer %d", s.asked)
}

func (s *changingThread) Get(context.Context, *connect.Request[v1.GetThreadRequest]) (*connect.Response[v1.GetThreadResponse], error) {
	return connect.NewResponse(&v1.GetThreadResponse{Thread: &v1.Thread{Id: "s1", Name: s.next()}}), nil
}

func (s *changingThread) ListPrompts(context.Context, *connect.Request[v1.ListPromptsRequest]) (*connect.Response[v1.ListPromptsResponse], error) {
	return connect.NewResponse(&v1.ListPromptsResponse{Prompts: []*v1.SentPrompt{{ThreadId: "s1", Text: s.next()}}}), nil
}

func (s *changingThread) CheckPlacement(context.Context, *connect.Request[v1.CheckPlacementRequest]) (*connect.Response[v1.CheckPlacementResponse], error) {
	return connect.NewResponse(&v1.CheckPlacementResponse{Members: []*v1.MemberPlacement{{ProjectId: "p1", ProjectName: s.next(), Outcome: v1.PlacementOutcome_PLACEMENT_OUTCOME_NEW}}}), nil
}

func (s *changingThread) SnoozeEvents(context.Context, *connect.Request[v1.SnoozeEventsRequest]) (*connect.Response[v1.SnoozeEventsResponse], error) {
	return connect.NewResponse(&v1.SnoozeEventsResponse{PullRequests: []*v1.SnoozePullRequestEvents{{Target: "o/r#1", Number: 1, Title: s.next(), Conditions: []string{"merged"}}}}), nil
}

func (s *changingThread) McpStatus(context.Context, *connect.Request[v1.McpStatusRequest]) (*connect.Response[v1.McpStatusResponse], error) {
	return connect.NewResponse(&v1.McpStatusResponse{Status: &v1.ThreadMcpStatus{Servers: []*v1.McpServer{{Name: s.next(), Status: v1.McpServerStatus_MCP_SERVER_STATUS_CONNECTED}}}}), nil
}

func (s *changingThread) McpReconnect(context.Context, *connect.Request[v1.McpReconnectRequest]) (*connect.Response[v1.McpReconnectResponse], error) {
	name := s.next()
	return connect.NewResponse(&v1.McpReconnectResponse{Status: &v1.ThreadMcpStatus{Servers: []*v1.McpServer{{Name: name, Status: v1.McpServerStatus_MCP_SERVER_STATUS_CONNECTED}}}}), nil
}

// The thread commands that print what one call of the thread service answers print its text
// and its --json (the read's record, made by the read's converter) of that one answer, and do
// not read the record again for --json.
func TestThreadCommandsAskOnce(t *testing.T) {
	tests := []struct {
		cmd  string
		args map[string]string
		text string // what the text shows of the answer
	}{
		{"thread.get", map[string]string{"id": "s1"}, "answer 1"},
		{"thread.prompts", nil, "answer 1"},
		{"thread.placement.check", map[string]string{"projects": "p1"}, "answer 1"},
		{"thread.snooze.events", map[string]string{"id": "s1"}, "answer 1"},
		{"thread.mcp", map[string]string{"id": "s1"}, "answer 1"},
		{"thread.mcp-reconnect", map[string]string{"id": "s1", "server": "answer 1"}, "reconnected answer 1: connected"},
	}
	for _, tt := range tests {
		t.Run(tt.cmd, func(t *testing.T) {
			b := &changingThread{}
			r := command.NewRegistry()
			data := commandtest.WithData(r)
			emit := &commandtest.Emitter{}
			if err := command.RegisterThreadLifecycle(r, b, emit); err != nil {
				t.Fatal(err)
			}
			if err := command.RegisterMcp(r, b, emit); err != nil {
				t.Fatal(err)
			}
			res, err := r.Invoke(t.Context(), command.Context{}, tt.cmd, tt.args)
			if err != nil {
				t.Fatal(err)
			}
			js, err := json.Marshal(res.JSON)
			if err != nil {
				t.Fatal(err)
			}
			if b.asked != 1 || !strings.Contains(res.Message, tt.text) || !strings.Contains(string(js), "answer 1") || len(data.Asked()) != 0 {
				t.Errorf("asked %d times and read %v; text %q, --json %s", b.asked, data.Asked(), res.Message, js)
			}
		})
	}
}
