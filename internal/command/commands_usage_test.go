package command_test

import (
	"context"
	"encoding/json"
	"errors"
	"reflect"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func TestUsageGet(t *testing.T) {
	opus := pageapi.UsageBucket{Day: "2026-10-09", Model: "claude-opus-5-5", Requests: 2, Output: 100, CostUSD: 3}
	haiku := pageapi.UsageBucket{Day: "2026-10-09", Model: "claude-haiku-5-5", Requests: 1, Output: 50, CostUSD: 1}
	var asked []string
	reg := command.NewRegistry()
	reg.SetData(commandtest.NewData().
		AnswerFunc("usage.get", func(args json.RawMessage) (any, error) {
			asked = append(asked, string(args))
			var a pageapi.UsageGetArgs
			if err := json.Unmarshal(args, &a); err != nil {
				return nil, err
			}
			if a.Thread != "" {
				return pageapi.UsageReport{Buckets: []pageapi.UsageBucket{opus}, CostUSD: 3}, nil
			}
			return pageapi.UsageReport{Buckets: []pageapi.UsageBucket{opus, haiku}, CostUSD: 4}, nil
		}).
		Answer("thread.list", pageapi.ThreadListResult{Items: []pageapi.ThreadSummary{{ID: "s-1", Name: "demo"}}, Total: 1}).
		Answer("thread.agents", pageapi.ThreadAgentList{Items: []pageapi.ThreadAgent{{ID: "a1", Description: "Explore", State: "running",
			CostUSD: 1, Usage: &pageapi.ThreadTokens{Requests: 1, Output: 40}}}}))
	if err := command.RegisterUsage(reg); err != nil {
		t.Fatal(err)
	}
	inThread := command.Context{ActiveThreadID: "s-1"}
	tests := []struct {
		name    string
		ctx     command.Context
		args    map[string]string
		asks    string
		heading string
		agents  bool
		cost    float64
	}{
		{name: "one thread", args: map[string]string{"thread": "s-1"}, asks: `{"thread":"s-1"}`, heading: "Thread s-1 (demo): 2 requests", agents: true, cost: 3},
		{name: "one subagent", args: map[string]string{"thread": "s-1", "agent": "a1"}, asks: `{"agent":"a1","thread":"s-1"}`,
			heading: "Subagent a1 of thread s-1 (demo): 2 requests", cost: 3},
		{name: "from a day", args: map[string]string{"thread": "s-1", "from": "2026-10-01"}, asks: `{"from":"2026-10-01","thread":"s-1"}`,
			heading: "Thread s-1 (demo) since 2026-10-01: 2 requests", cost: 3},
		{name: "from a day to a day", args: map[string]string{"thread": "s-1", "from": "2026-10-01", "to": "2026-10-09"},
			asks: `{"from":"2026-10-01","thread":"s-1","to":"2026-10-09"}`, heading: "Thread s-1 (demo) from 2026-10-01 to 2026-10-09: 2 requests", cost: 3},
		{name: "every thread", asks: `{}`, heading: "All threads, removed ones too: 3 requests", cost: 4},
		{name: "inside a thread: that thread", ctx: inThread, asks: `{"thread":"s-1"}`, heading: "Thread s-1 (demo): 2 requests", agents: true, cost: 3},
		{name: "inside a thread with --all", ctx: inThread, args: map[string]string{"all": "true"}, asks: `{"all":true}`,
			heading: "All threads, removed ones too: 3 requests", cost: 4},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			asked = nil
			res, err := reg.Invoke(context.Background(), tt.ctx, "usage.get", tt.args)
			if err != nil {
				t.Fatal(err)
			}
			if !reflect.DeepEqual(asked, []string{tt.asks}) {
				t.Errorf("read with %v, want %s", asked, tt.asks)
			}
			if !strings.HasPrefix(res.Message, tt.heading) || strings.Contains(res.Message, "1 subagent (1 running)") != tt.agents {
				t.Errorf("message = %q", res.Message)
			}
			if rep, ok := res.JSON.(pageapi.UsageReport); !ok || rep.CostUSD != tt.cost {
				t.Errorf("json = %+v", res.JSON)
			}
		})
	}
	if _, err := reg.Invoke(context.Background(), command.Context{Window: true, ActiveView: "thread"}, "usage.get", nil); err == nil {
		t.Error("usage.get ran from the GUI; it is the CLI's (the palette has usage.open)")
	}
	_, err := reg.Invoke(context.Background(), command.Context{}, "usage.get", map[string]string{"all": "true", "thread": "s-1"})
	var argErr *command.ArgError
	if !errors.As(err, &argErr) || argErr.Arg != "all" {
		t.Errorf("--all with a thread: err = %v, want an ArgError for all", err)
	}
}
