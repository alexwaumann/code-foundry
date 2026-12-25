package pageop

import (
	"context"

	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.ThreadAgents, threadAgents{d}) })
}

// threadAgents is a thread's subagents. The store publishes what they do at most once a second.
type threadAgents struct{ Deps }

func (threadAgents) Normalize(a *pageapi.OnThread) error { return needThread(&a.Thread) }

func (p threadAgents) Read(_ context.Context, a pageapi.OnThread) (out pageapi.ThreadAgentList, err error) {
	t, err := p.Threads.thread(string(a.Thread))
	if err != nil {
		return out, err
	}
	for i, m := range p.Threads.messages.Agents(t.AgentRuns) {
		run := t.AgentRuns[i]
		used, cost, unpriced := p.Threads.priced(run.Usage)
		agent := pageapi.ThreadAgent{
			ID: m.GetId(), ToolUseID: m.GetToolUseId(), ParentID: m.GetParentId(), SpawnDepth: m.GetSpawnDepth(), Description: m.GetDescription(),
			AgentType: m.GetAgentType(), Model: m.GetModel(), Effort: m.GetEffort(), Background: m.GetBackground(),
			State: named[pageapi.ThreadAgentState](m.GetStatus()), Activity: m.GetActivity(), LastTool: m.GetLastTool(),
			ContextTokens: int(m.GetTotalTokens()), ToolUses: int(m.GetToolUses()), DurationMS: int(m.GetDurationMs()), Summary: m.GetSummary(), Error: m.GetError(),
			StartedAt: timeOf(m.GetStartedAt()), ResumedAt: timeOf(m.GetResumedAt()), EndedAt: timeOf(m.GetEndedAt()), NoteItemID: m.GetNoteItemId(),
			CostUSD: cost, Unpriced: unpriced, Usage: threadTokens(used),
		}
		if agent.State == "" { // known only from its transcript, from before the store followed agents
			agent.State = "done"
			if run.Open {
				agent.State = "running"
			}
		}
		out.Items = append(out.Items, agent)
	}
	return out, nil
}

func (p threadAgents) Changes(a pageapi.OnThread) []plugin.Change {
	return []plugin.Change{calm(p.onThread(string(a.Thread)))}
}
