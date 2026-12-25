package command_test

import (
	"context"
	"encoding/json"
	"fmt"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/api"
	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/internal/store/thread/threadtest"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func newAgentsRegistry(t *testing.T) (*command.Registry, *threadtest.Fake, *commandtest.Emitter) {
	t.Helper()
	b := bus.New()
	fake := threadtest.New(b)
	reg := newRegistry()
	emit := &commandtest.Emitter{Delivered: 1, OpenWindows: 1}
	if err := command.RegisterAgents(reg, api.NewThread(fake, b), emit); err != nil {
		t.Fatal(err)
	}
	fake.Put(thread.Thread{ID: "s1", Name: "fix", State: thread.StateConnected})
	return reg, fake, emit
}

func TestAgentsCommandsAvailability(t *testing.T) {
	reg, _, _ := newAgentsRegistry(t)
	tests := []struct {
		name string
		ctx  command.Context
		want bool
	}{
		{"cli", command.Context{ActiveThreadID: "s1"}, true},
		{"gui thread", command.Context{ActiveThreadID: "s1", Window: true, ActiveView: "thread"}, true},
		{"no thread", command.Context{Window: true, ActiveView: "projects"}, false},
	}
	for _, tt := range tests {
		for _, name := range []string{"thread.agents"} {
			c, _ := reg.Get(name)
			if got := c.Available(tt.ctx); got != tt.want {
				t.Errorf("%s %s: available = %v", tt.name, name, got)
			}
		}
	}
}

// thread agents reads thread.agents once, and its text and --json show that one answer.
func TestThreadAgentsCommandReadsOnce(t *testing.T) {
	reg, _, _ := newAgentsRegistry(t)
	data := changingData(reg, "thread.agents", func(n int) any {
		return pageapi.ThreadAgentList{Items: []pageapi.ThreadAgent{{ID: "a1", Description: fmt.Sprintf("answer %d", n), SpawnDepth: 1, State: "done"}}}
	})
	res, err := reg.Invoke(context.Background(), command.Context{}, "thread.agents", map[string]string{"thread": "s1"})
	if err != nil {
		t.Fatal(err)
	}
	readOnce(t, data, res, "answer 1")
	if got := data.Asked()[0].ArgsJSON; got != `{"thread":"s1"}` {
		t.Errorf("read with %s", got)
	}
	data.AnswerFunc("thread.agents", func(json.RawMessage) (any, error) { return nil, pageapi.Errorf(pageapi.NotFound, "no thread") })
	if _, err := reg.Invoke(context.Background(), command.Context{}, "thread.agents", map[string]string{"thread": "nope"}); err == nil {
		t.Error("a read that fails: no error")
	}
}

func TestFormatAgents(t *testing.T) {
	now := time.Date(2026, 10, 14, 12, 0, 0, 0, time.UTC)
	at := func(d time.Duration) time.Time { return now.Add(-d) }
	tests := []struct {
		name string
		runs []pageapi.ThreadAgent
		want string
	}{
		{name: "none", want: "no subagent runs in this thread"},
		{
			name: "a run",
			runs: []pageapi.ThreadAgent{{Description: "Outer", AgentType: "general-purpose", SpawnDepth: 1, State: "done", DurationMS: 4000}},
			want: "Agents: 0 running (0 in the background) · 1 this thread\n" +
				"NAME   TYPE             MODEL    MODE        STATUS  ELAPSED  TOOLS  TOKENS\n" +
				"Outer  general-purpose  inherit  foreground  done    4s       -      -",
		},
		{
			name: "every state, nested, woken",
			runs: []pageapi.ThreadAgent{
				{Description: "Slow count", AgentType: "general-purpose", Model: "haiku", Effort: "low", Background: true, SpawnDepth: 1,
					State: "running", StartedAt: at(time.Hour), ResumedAt: at(12 * time.Second), ToolUses: 3, ContextTokens: 16137,
					Activity: "Running Sleep 6 seconds", LastTool: "Bash"},
				{Description: "Outer", AgentType: "general-purpose", SpawnDepth: 1, State: "done",
					StartedAt: at(2 * time.Hour), EndedAt: at(2*time.Hour - 65*time.Second), ContextTokens: 950, Summary: "outer done\nmore"},
				{Description: "Inner", SpawnDepth: 2, State: "failed", Error: "stopped", DurationMS: 2*3600_000 + 5*60_000},
				{AgentType: "Explore", SpawnDepth: 3, ContextTokens: 1_250_000},
			},
			want: "Agents: 1 running (1 in the background) · 4 this thread\n" +
				"NAME         TYPE             MODEL      MODE        STATUS   ELAPSED  TOOLS  TOKENS\n" +
				"Slow count   general-purpose  haiku low  background  running  12s      3      16.1k\n" +
				"Outer        general-purpose  inherit    foreground  done     1m 05s   -      950\n" +
				"↳ Inner      -                inherit    foreground  failed   2h 05m   -      -\n" +
				"  ↳ Explore  Explore          inherit    foreground  -        -        -      1.2M\n" +
				"\n" +
				"Slow count: Running Sleep 6 seconds (Bash)\nOuter: outer done\nInner: error: stopped",
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := command.FormatAgents(tt.runs, now); got != tt.want {
				t.Errorf("got\n%s\nwant\n%s", got, tt.want)
			}
		})
	}
}
