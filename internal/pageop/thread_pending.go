package pageop

import (
	"context"
	"encoding/json"
	"slices"
	"strings"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.ThreadPending, threadPending{d}) })
}

// threadPending is what threads wait for the user to answer, from their logs. Those of a
// running thread are in memory, and no other thread waits for anything.
type threadPending struct{ Deps }

func (threadPending) Normalize(a *pageapi.ThreadPendingArgs) error {
	a.ID = strings.TrimSpace(a.ID)
	return nil
}

func (p threadPending) Read(ctx context.Context, a pageapi.ThreadPendingArgs) (out pageapi.PendingRequests, err error) {
	list := p.Threads.Snapshot().Threads
	if a.ID != "" {
		t, err := p.Threads.thread(a.ID)
		if err != nil {
			return out, err
		}
		list = []thread.Thread{t}
	}
	for _, t := range list {
		if !t.MayAsk() {
			continue
		}
		items, err := p.Threads.PendingItems(ctx, t.ID)
		if err != nil {
			if a.ID == "" && storeError(err).(*pageapi.Error).Code == pageapi.NotFound {
				continue // removed meanwhile
			}
			return out, storeError(err)
		}
		for _, it := range items {
			out.Requests = append(out.Requests, pageapi.PendingRequest{
				ThreadID: t.ID, ThreadName: t.Name, ItemID: it.ID, CreatedAt: it.CreatedAt, Summary: it.Summary(), ThreadRequest: threadRequest(p.Threads.messages.Item(it), false),
			})
		}
	}
	slices.SortStableFunc(out.Requests, func(a, b pageapi.PendingRequest) int { return a.CreatedAt.Compare(b.CreatedAt) })
	return out, nil
}

func (p threadPending) Changes(a pageapi.ThreadPendingArgs) []plugin.Change {
	return []plugin.Change{plugin.Paced(often, p.onThreadLog(a.ID, thread.PendingChanged{}), p.onThread(a.ID))}
}

// requestOf is the permission or the question that it is, nil for any other item.
func requestOf(it *v1.ThreadItem) *v1.ThreadRequestItem {
	if q := it.GetQuestion(); q != nil {
		return q
	}
	return it.GetPermission()
}

// threadRequest is what it asks of the user, all of it or at the sizes of a list.
func threadRequest(it *v1.ThreadItem, whole bool) pageapi.ThreadRequest {
	r := requestOf(it)
	out := pageapi.ThreadRequest{
		RequestID: r.GetRequestId(), Kind: pageapi.RequestPermission, Tool: r.GetToolName(), ToolUseID: r.GetToolUseId(), DisplayName: r.GetDisplayName(),
		Title: r.GetTitle(), Description: r.GetDescription(), Input: r.GetInputJson(), BlockedPath: r.GetBlockedPath(), Reason: r.GetDecisionReason(),
		AllowForSession: r.GetSuggestionsJson() != "", AgentID: r.GetAgentId(),
	}
	var input struct {
		Plan      string
		Questions []pageapi.ThreadQuestion
	}
	_ = json.Unmarshal([]byte(r.GetInputJson()), &input) // of any other tool it can be anything
	switch {
	case it.GetQuestion() != nil:
		out.Kind, out.Questions = pageapi.RequestQuestion, input.Questions
	case r.GetToolName() == planTool:
		out.Kind, out.Plan = pageapi.RequestPlan, input.Plan
	}
	if !whole {
		var input, plan bool
		out.Input, input = cut(out.Input, maxToolText)
		out.Plan, plan = cut(out.Plan, maxItemText)
		out.InputCut = input || plan
	}
	if u := r.GetPassedUp(); u != nil {
		out.PassedUp = &pageapi.PassedUpRequest{ThreadID: u.GetFromThreadId(), Name: u.GetFromName(), ThreadAsk: u.GetThreadAsk(), Assuming: u.GetAssuming(), ByApp: u.GetByApp()}
	}
	return out
}

// planTool is the tool with which Claude asks to have its plan approved.
const planTool = "ExitPlanMode"
