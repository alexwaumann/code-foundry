package pageop

import (
	"context"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.ThreadAgents, threadAgents{d}) })
}

// threadAgents is a thread's subagents. The store publishes what they do at most once a second.
type threadAgents struct{ Deps }

func (threadAgents) Normalize(a *pageapi.ThreadIDArgs) error { return needID(&a.ID) }

func (p threadAgents) Read(_ context.Context, a pageapi.ThreadIDArgs) (out pageapi.ThreadAgentList, err error) {
	t, err := p.Threads.thread(a.ID)
	if err != nil {
		return out, err
	}
	for i, m := range p.Threads.messages.Agents(t.AgentRuns) {
		run := t.AgentRuns[i]
		used, cost, unpriced := p.Threads.priced(run.Usage)
		agent := pageapi.ThreadAgent{
			ID: m.GetId(), ToolUseID: m.GetToolUseId(), ParentID: m.GetParentId(), SpawnDepth: m.GetSpawnDepth(), Description: m.GetDescription(),
			AgentType: m.GetAgentType(), Model: m.GetModel(), Effort: m.GetEffort(), Background: m.GetBackground(),
			Status: named[pageapi.ThreadAgentStatus](m.GetStatus()), Activity: m.GetActivity(), LastTool: m.GetLastTool(),
			ContextTokens: int(m.GetTotalTokens()), ToolUses: int(m.GetToolUses()), DurationMS: int(m.GetDurationMs()), Summary: m.GetSummary(), Error: m.GetError(),
			StartedAt: timeOf(m.GetStartedAt()), ResumedAt: timeOf(m.GetResumedAt()), EndedAt: timeOf(m.GetEndedAt()), NoteItemID: m.GetNoteItemId(),
			CostUSD: cost, Unpriced: unpriced, Usage: threadTokens(used),
		}
		if agent.Status == "" { // known only from its transcript, from before the store followed agents
			agent.Status = pageapi.ThreadAgentStatus(v1.ThreadAgentStatus_THREAD_AGENT_STATUS_DONE.String())
			if run.Open {
				agent.Status = pageapi.ThreadAgentStatus(v1.ThreadAgentStatus_THREAD_AGENT_STATUS_RUNNING.String())
			}
		}
		out.Agents = append(out.Agents, agent)
	}
	return out, nil
}

func (p threadAgents) Changes(a pageapi.ThreadIDArgs) []plugin.Change {
	return []plugin.Change{plugin.Paced(often, p.onThread(a.ID))}
}
