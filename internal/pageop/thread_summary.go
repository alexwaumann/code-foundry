package pageop

import (
	"time"

	"google.golang.org/protobuf/types/known/timestamppb"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// ThreadSummary is a thread as thread.get, thread.list and the app's thread events give it.
func ThreadSummary(t *v1.Thread) pageapi.ThreadSummary {
	out := pageapi.ThreadSummary{
		ID: t.GetId(), ProjectID: t.GetProjectId(), ProjectIDs: t.GetProjectIds(), WorktreePath: t.GetWorktreePath(),
		Name: t.GetName(), AutoNamed: t.GetAutoNamed(), NameProvisional: t.GetNameProvisional(), Naming: t.GetNaming(),
		Model: t.GetModel(), Effort: t.GetEffort(), EffortPending: t.GetEffortPending(), PermissionMode: named[pageapi.PermissionMode](t.GetPermissionMode()),
		State: named[pageapi.ThreadState](t.GetState()), Status: named[pageapi.ThreadStatus](t.GetStatus()),
		CreatedAt: timeOf(t.GetCreatedAt()), LastActivityAt: timeOf(t.GetLastActivityAt()), StatusChangedAt: timeOf(t.GetStatusChangedAt()),
		StatusReason: t.GetStatusReason(), BusyTool: t.GetBusyTool(), BusyUnderPassUp: t.GetBusyUnderPassUp(), TurnStartedAt: timeOf(t.GetTurnStartedAt()),
		Branch: t.GetBranch(), BaseRef: t.GetBaseRef(), CreatedWorktree: t.GetCreatedWorktree(), WorkspaceID: t.GetWorkspaceId(),
		PendingWorktree: t.GetPendingWorktreePath(), Setup: threadSetup(t.GetSetup()), Pinned: t.GetPinned(),
		ArchivedAt: timeOf(t.GetArchivedAt()), SnoozedUntil: timeOf(t.GetSnoozedUntil()), SavedAt: timeOf(t.GetSavedAt()),
		AutoSavedAfter: int(t.GetAutoSavedAfter().AsDuration() / time.Second), SnoozeEndedBy: t.GetSnoozeEndedBy(),
		CreatedBy: t.GetCreatedBy(), CreatedByName: t.GetCreatedByName(), Brief: t.GetBrief(), ParentID: t.GetParentId(), Labels: t.GetLabels(),
		AgentsRunning: t.GetAgentsRunning(), CostUSD: t.GetCostUsd(), Unpriced: t.GetUnpriced(), BudgetUSD: t.GetBudgetUsd(), UsageTotal: threadTokens(t.GetUsage()),
		ContextTokens: int(t.GetContextTokens()), ContextWindow: int(t.GetContextWindow()),
		CacheExpiresAt: timeOf(t.GetCacheExpiresAt()), ContextRereadUSD: t.GetContextRereadUsd(),
		ClaudeSessionID: t.GetClaudeSessionId(), Epoch: t.GetEpoch(), ReseedPending: t.GetReseedPending(), TranscriptMissing: t.GetTranscriptMissing(),
		ExitCode: t.GetExitCode(), DisconnectReason: closed[pageapi.DisconnectReason](t.GetDisconnectReason()), LastError: t.GetLastError(),
		PluginEnvStale: t.GetPluginEnvStale(), PluginEnvChange: t.GetPluginEnvChange(), Owner: t.GetOwner(), ResidentName: t.GetResidentName(),
	}
	for _, c := range t.GetCheckoutPaths() {
		if c.GetPath() != "" { // else the thread has not recorded it yet
			out.Checkouts = append(out.Checkouts, pageapi.ThreadCheckout{ProjectID: c.GetProjectId(), Path: c.GetPath()})
		}
	}
	for _, l := range t.GetLinkedPullRequests() {
		out.LinkedPullRequests = append(out.LinkedPullRequests, pageapi.LinkedPullRequest{
			PullRequestTarget: pageapi.PullRequestTarget{Repo: l.GetSlug(), Number: l.GetNumber()}, URL: l.GetUrl(), LinkedAt: timeOf(l.GetLinkedAt()),
			Role: named[pageapi.LinkedPullRequestRole](l.GetRole()), ReviewHeadSHA: l.GetReviewHeadSha(), ReviewedAt: timeOf(l.GetReviewedAt()),
		})
	}
	if r := t.GetRetry(); r != nil {
		out.Retry = &pageapi.ThreadRetry{Attempt: r.GetAttempt(), MaxRetries: r.GetMaxRetries(), RetryAt: timeOf(r.GetRetryAt()), ErrorStatus: r.GetErrorStatus(), Error: r.GetError()}
	}
	if m := t.GetPendingMove(); m != nil {
		out.PendingMove = &pageapi.ThreadMove{ProjectID: m.GetProjectId(), WorkspaceID: m.GetWorkspaceId(), WorktreePath: m.GetWorktreePath(), Branch: m.GetBranch()}
	}
	if t.GetReportStatus() != 0 {
		out.Report = &pageapi.ThreadReport{
			Status: named[pageapi.ThreadReportStatus](t.GetReportStatus()), Summary: t.GetReportSummary(), Data: t.GetReportData(),
			At: timeOf(t.GetReportAt()), Stale: t.GetReportStale(),
		}
	}
	if e := t.GetSnoozeEvent(); e != nil {
		out.SnoozeEvent = &pageapi.ThreadSnoozeEvent{
			Kind: closed[pageapi.SnoozeEventKind](e.GetKind()), Target: e.GetTarget(), Condition: closed[pageapi.ThreadSubscriptionCondition](e.GetCondition()), Args: nameValues(e.GetArgs()), Title: e.GetTitle(),
			PluginName: e.GetPluginName(), Label: e.GetLabel(), WaitingFor: e.GetWaitingFor(), SnoozedAt: timeOf(e.GetSince()),
		}
	}
	b := pageapi.ThreadBackground{AgentCount: t.GetBackgroundAgentsRunning(), ShellCount: t.GetBackgroundShellsRunning(), WakePending: t.GetBackgroundWakePending()}
	for _, s := range t.GetBackgroundShells() {
		shell := pageapi.BackgroundShell{TaskID: s.GetTaskId(), Description: s.GetDescription(), Command: s.GetCommand(), StartedAt: timeOf(s.GetStartedAt())}
		for _, p := range s.GetPorts() {
			shell.Ports = append(shell.Ports, int32(p))
		}
		b.Shells = append(b.Shells, shell)
	}
	if b.AgentCount > 0 || b.ShellCount > 0 || len(b.Shells) > 0 || b.WakePending {
		out.Background = &b
	}
	return out
}

func threadSetup(s *v1.ThreadSetup) *pageapi.ThreadSetup {
	if s == nil {
		return nil
	}
	out := &pageapi.ThreadSetup{
		Phase: named[pageapi.ThreadSetupPhase](s.GetPhase()), StartedAt: timeOf(s.GetStartedAt()), EndedAt: timeOf(s.GetEndedAt()),
		Error: s.GetError(), Background: s.GetBackground(),
	}
	for _, st := range s.GetSteps() {
		out.Steps = append(out.Steps, pageapi.ThreadSetupStep{
			Kind: named[pageapi.ThreadSetupStepKind](st.GetKind()), Status: named[pageapi.ThreadSetupStepStatus](st.GetStatus()),
			ProjectID: st.GetProjectId(), ProjectName: st.GetProjectName(), Ref: st.GetRef(), RefAt: timeOf(st.GetRefAt()), Branch: st.GetBranch(),
			Existing: st.GetExisting(), StartedAt: timeOf(st.GetStartedAt()), EndedAt: timeOf(st.GetEndedAt()), Warning: st.GetWarning(), Error: st.GetError(),
		})
	}
	return out
}

// threadTokens is the sum of the buckets, none without any.
func threadTokens(buckets []*v1.UsageBucket) *pageapi.ThreadTokens {
	if len(buckets) == 0 {
		return nil
	}
	var sum pageapi.ThreadTokens
	for _, b := range buckets {
		sum.Requests += int(b.GetRequests())
		sum.Input += int(b.GetInput())
		sum.Output += int(b.GetOutput())
		sum.CacheRead += int(b.GetCacheRead())
		sum.CacheWrite += int(b.GetCacheWrite_5M() + b.GetCacheWrite_1H())
	}
	return &sum
}

// timeOf is a message's time, zero for none.
func timeOf(t *timestamppb.Timestamp) time.Time {
	if t == nil {
		return time.Time{}
	}
	return t.AsTime()
}
