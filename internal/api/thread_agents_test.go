package api

import (
	"testing"
	"time"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

func agentsSample(at time.Time) []thread.AgentRun {
	return []thread.AgentRun{
		{ID: "a1", ToolUseID: "toolu_1", Description: "Slow count", AgentType: "general-purpose", Model: "haiku", Effort: "low",
			Background: true, SpawnDepth: 1, Status: thread.AgentRunning, Activity: "Running ls", LastTool: "Bash",
			TotalTokens: 14140, ToolUses: 1, DurationMS: 1380, StartedAt: at, ResumedAt: at.Add(time.Minute)},
		{ID: "a2", Description: "Outer", SpawnDepth: 1, Status: thread.AgentDone, Summary: "outer done", StartedAt: at, EndedAt: at.Add(time.Second)},
		{ID: "a3", ParentID: "a2", Description: "Inner", SpawnDepth: 2, Status: thread.AgentFailed, Error: "stopped", NoteItemID: "agent-1"},
		{ID: "a4", Status: "newer"},
	}
}

func TestThreadAgentCounts(t *testing.T) {
	runs := agentsSample(time.Now())
	runs = append(runs, thread.AgentRun{ID: "a5", Background: true, SpawnDepth: 2, Status: thread.AgentRunning})
	p := threadToProto(thread.Thread{ID: "s1", AgentRuns: runs, BackgroundShellsRunning: 3})
	if p.GetAgentsRunning() != 2 || p.GetBackgroundAgentsRunning() != 1 || p.GetBackgroundShellsRunning() != 3 {
		t.Errorf("running %d, background %d, shells %d", p.GetAgentsRunning(), p.GetBackgroundAgentsRunning(), p.GetBackgroundShellsRunning())
	}
	// The wake hold travels too (restarts and archive confirm it as background work).
	if p.GetBackgroundWakePending() || !threadToProto(thread.Thread{ID: "s2", WakePending: true}).GetBackgroundWakePending() {
		t.Error("background_wake_pending mapping")
	}
	want := []v1.AgentRunStatus{v1.AgentRunStatus_AGENT_RUN_STATUS_OPEN, v1.AgentRunStatus_AGENT_RUN_STATUS_CLOSED,
		v1.AgentRunStatus_AGENT_RUN_STATUS_CLOSED, v1.AgentRunStatus_AGENT_RUN_STATUS_CLOSED, v1.AgentRunStatus_AGENT_RUN_STATUS_OPEN}
	for i, r := range p.GetAgentRuns() {
		if r.GetStatus() != want[i] {
			t.Errorf("run %s status %v want %v", r.GetId(), r.GetStatus(), want[i])
		}
	}
	// A row from before the lifecycle (no status) follows Open.
	old := threadToProto(thread.Thread{ID: "s2", AgentRuns: []thread.AgentRun{{ID: "x", Open: true}}})
	if old.GetAgentRuns()[0].GetStatus() != v1.AgentRunStatus_AGENT_RUN_STATUS_OPEN {
		t.Errorf("old open run %v", old.GetAgentRuns()[0])
	}
}
