// Package publicrecord makes the records of the contract (pluginsdk/pageapi) of the daemon's
// messages: what a page reads and what a command prints with --json are made here, so the two
// say the same of a thread. internal/publicvalue gives their values their words.
package publicrecord

import (
	"encoding/json"
	"reflect"
	"slices"
	"strings"
	"time"

	"google.golang.org/protobuf/reflect/protoreflect"
	"google.golang.org/protobuf/types/known/timestamppb"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/publicvalue"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// Thread is a thread as thread.list and the app's thread events give it.
func Thread(t *v1.Thread) pageapi.ThreadSummary {
	plugin, _ := strings.CutPrefix(t.GetOwner(), "plugin:")
	out := pageapi.ThreadSummary{
		ID: t.GetId(), ProjectID: t.GetProjectId(), ProjectIDs: t.GetProjectIds(), WorktreePath: t.GetWorktreePath(),
		Name: t.GetName(), AutoNamed: t.GetAutoNamed(), NameProvisional: t.GetNameProvisional(), Naming: t.GetNaming(),
		Model: t.GetModel(), Effort: t.GetEffort(), EffortPending: t.GetEffortPending(), PermissionMode: Named[pageapi.PermissionMode](t.GetPermissionMode()),
		State: Named[pageapi.ThreadState](t.GetState()), Status: Named[pageapi.ThreadStatus](t.GetStatus()),
		CreatedAt: Time(t.GetCreatedAt()), LastActivityAt: Time(t.GetLastActivityAt()), StatusChangedAt: Time(t.GetStatusChangedAt()),
		Needs: Closed[pageapi.ThreadNeed](t.GetNeeds()), NeedsAnswer: t.GetNeedsAnswer(),
		StatusReason: t.GetStatusReason(), BusyTool: t.GetBusyTool(), BusyUnderPassUp: t.GetBusyUnderPassUp(), TurnStartedAt: Time(t.GetTurnStartedAt()),
		Branch: t.GetBranch(), BaseRef: t.GetBaseRef(), CreatedWorktree: t.GetCreatedWorktree(), WorkspaceID: t.GetWorkspaceId(),
		PendingWorktree: t.GetPendingWorktreePath(), Setup: threadSetup(t.GetSetup()), Pinned: t.GetPinned(),
		ArchivedAt: Time(t.GetArchivedAt()), SnoozedUntil: Time(t.GetSnoozedUntil()), SavedAt: Time(t.GetSavedAt()),
		AutoSavedAfter: int(t.GetAutoSavedAfter().AsDuration() / time.Second), SnoozeEndedBy: t.GetSnoozeEndedBy(),
		CreatedBy: t.GetCreatedBy(), CreatedByName: t.GetCreatedByName(), Brief: t.GetBrief(), ParentID: t.GetParentId(), Labels: t.GetLabels(),
		AgentsRunning: t.GetAgentsRunning(), CostUSD: t.GetCostUsd(), Unpriced: t.GetUnpriced(), BudgetUSD: t.GetBudgetUsd(), UsageTotal: Tokens(t.GetUsage()),
		ContextTokens: int(t.GetContextTokens()), ContextWindow: int(t.GetContextWindow()),
		CacheExpiresAt: Time(t.GetCacheExpiresAt()), ContextRereadUSD: t.GetContextRereadUsd(),
		ClaudeSessionID: t.GetClaudeSessionId(), Epoch: t.GetEpoch(), ReseedPending: t.GetReseedPending(), TranscriptMissing: t.GetTranscriptMissing(),
		ExitCode: t.GetExitCode(), DisconnectReason: Closed[pageapi.DisconnectReason](t.GetDisconnectReason()), Error: t.GetLastError(),
		PluginEnvStale: t.GetPluginEnvStale(), PluginEnvChange: t.GetPluginEnvChange(), Plugin: plugin, ResidentName: t.GetResidentName(),
	}
	for _, c := range t.GetCheckoutPaths() {
		if c.GetPath() != "" { // else the thread has not recorded it yet
			out.Checkouts = append(out.Checkouts, pageapi.ThreadCheckout{ProjectID: c.GetProjectId(), Path: c.GetPath()})
		}
	}
	for _, l := range t.GetLinkedPullRequests() {
		out.LinkedPullRequests = append(out.LinkedPullRequests, LinkedPullRequest(l))
	}
	if r := t.GetRetry(); r != nil {
		out.Retry = &pageapi.ThreadRetry{Attempt: r.GetAttempt(), MaxRetries: r.GetMaxRetries(), RetryAt: Time(r.GetRetryAt()), ErrorStatus: r.GetErrorStatus(), Error: r.GetError()}
	}
	if m := t.GetPendingMove(); m != nil {
		out.PendingMove = &pageapi.ThreadMove{ProjectID: m.GetProjectId(), WorkspaceID: m.GetWorkspaceId(), WorktreePath: m.GetWorktreePath(), Branch: m.GetBranch()}
	}
	if t.GetReportStatus() != 0 {
		out.Report = &pageapi.ThreadReport{
			Status: Named[pageapi.ThreadReportStatus](t.GetReportStatus()), Summary: t.GetReportSummary(), Data: ReportData(t.GetReportData()),
			CreatedAt: Time(t.GetReportAt()), Stale: t.GetReportStale(),
		}
	}
	if e := t.GetSnoozeEvent(); e != nil {
		out.SnoozeEvent = &pageapi.ThreadSnoozeEvent{
			Target: snoozeTarget(e.GetKind(), e.GetTarget()), Condition: Closed[pageapi.ThreadSubscriptionCondition](e.GetCondition()), Args: NameValues(e.GetArgs()), Title: e.GetTitle(),
			PluginName: e.GetPluginName(), Label: e.GetLabel(), WaitingFor: e.GetWaitingFor(), SnoozedAt: Time(e.GetSince()),
		}
	}
	b := pageapi.ThreadBackground{AgentCount: t.GetBackgroundAgentsRunning(), ShellCount: t.GetBackgroundShellsRunning(), WakePending: t.GetBackgroundWakePending(),
		Shells: Shells(t.GetBackgroundShells())}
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
		Phase: Named[pageapi.ThreadSetupPhase](s.GetPhase()), StartedAt: Time(s.GetStartedAt()), EndedAt: Time(s.GetEndedAt()),
		Error: s.GetError(), Background: s.GetBackground(),
	}
	for _, st := range s.GetSteps() {
		out.Steps = append(out.Steps, pageapi.ThreadSetupStep{
			Kind: Named[pageapi.ThreadSetupStepKind](st.GetKind()), State: Named[pageapi.ThreadSetupStepState](st.GetStatus()),
			ProjectID: st.GetProjectId(), ProjectName: st.GetProjectName(), Ref: st.GetRef(), RefCommittedAt: Time(st.GetRefAt()), Branch: st.GetBranch(),
			Existing: st.GetExisting(), StartedAt: Time(st.GetStartedAt()), EndedAt: Time(st.GetEndedAt()), Warning: st.GetWarning(), Error: st.GetError(),
		})
	}
	return out
}

// Tokens is the sum of the buckets, none without any.
func Tokens(buckets []*v1.UsageBucket) *pageapi.ThreadTokens {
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

// Time is a message's time, zero for none.
func Time(t *timestamppb.Timestamp) time.Time {
	if t == nil {
		return time.Time{}
	}
	return t.AsTime()
}

// ReportData is what a thread reported beside its summary, which the app keeps as the text it was
// given. That is a JSON object, but one that does not parse is given as a JSON string.
func ReportData(stored string) json.RawMessage {
	switch {
	case stored == "":
		return nil
	case json.Valid([]byte(stored)):
		return json.RawMessage(stored)
	}
	s, _ := json.Marshal(stored) // a string always marshals
	return s
}

// Named is an enum's value as a page gets it, "" for one that says nothing.
func Named[T pageapi.Enum](e protoreflect.Enum) T { return Closed[T](publicvalue.Of(e)) }

// Closed is a word of a store as one of T's values, "" for one that T does not have. What
// Claude Code or GitHub calls something can get a new word any day, and a page then rather
// misses that field than the whole result.
func Closed[T pageapi.Enum](word string) T {
	var v T
	if word = publicvalue.Word(word); slices.Contains(v.Values(), word) {
		reflect.ValueOf(&v).Elem().SetString(word)
	}
	return v
}

// NameValues is m in the order of its names.
func NameValues(m map[string]string) []pageapi.NameValue {
	out := []pageapi.NameValue{}
	for name, value := range m {
		out = append(out, pageapi.NameValue{Name: name, Value: value})
	}
	slices.SortFunc(out, func(a, b pageapi.NameValue) int { return strings.Compare(a.Name, b.Name) })
	return out
}

// LinkedPullRequest is a pull request linked to a thread, as the thread's record has it.
func LinkedPullRequest(l *v1.LinkedPullRequest) pageapi.LinkedPullRequest {
	return pageapi.LinkedPullRequest{
		PullRequestTarget: pageapi.PullRequestTarget{Repo: l.GetSlug(), Number: l.GetNumber()}, URL: l.GetUrl(), LinkedAt: Time(l.GetLinkedAt()),
		Role: Named[pageapi.LinkedPullRequestRole](l.GetRole()), ReviewHeadSHA: l.GetReviewHeadSha(), ReviewedAt: Time(l.GetReviewedAt()),
	}
}

// Shells are a thread's background shells as its record has them.
func Shells(list []*v1.BackgroundShell) []pageapi.BackgroundShell {
	out := []pageapi.BackgroundShell{}
	for _, s := range list {
		shell := pageapi.BackgroundShell{TaskID: s.GetTaskId(), Description: s.GetDescription(), Command: s.GetCommand(), StartedAt: Time(s.GetStartedAt()), Ports: []int32{}}
		for _, p := range s.GetPorts() {
			shell.Ports = append(shell.Ports, int32(p))
		}
		out = append(out, shell)
	}
	return out
}

// Subscriptions are what wake threads, as thread.subscriptions gives them.
func Subscriptions(list []*v1.ThreadSubscription) []pageapi.ThreadSubscription {
	out := []pageapi.ThreadSubscription{}
	for _, s := range list {
		out = append(out, pageapi.ThreadSubscription{
			ID: s.GetId(), SubscriberID: s.GetSubscriberThreadId(), SubscriberName: s.GetSubscriberName(),
			Target: subscriptionTarget(s.GetTarget(), s.GetTargetId()), TargetName: s.GetTargetName(), TargetStatus: s.GetTargetStatus(),
			Condition: Named[pageapi.ThreadSubscriptionCondition](s.GetCondition()), Repeat: s.GetRepeat(), Note: s.GetNote(), Args: NameValues(s.GetArgs()),
			CreatedAt: Time(s.GetCreatedAt()), FiredCount: int(s.GetFiredCount()), LastFiredAt: Time(s.GetLastFiredAt()),
		})
	}
	return out
}

// SlashCommands are Claude Code's own slash commands as thread.commands.builtin gives them.
func SlashCommands(list []*v1.SlashCommand) (out []pageapi.SlashCommand) {
	for _, c := range list {
		out = append(out, pageapi.SlashCommand{
			Name: c.GetName(), Description: c.GetDescription(), ArgumentHint: c.GetArgumentHint(), Aliases: c.GetAliases(), Builtin: c.GetBuiltin(),
		})
	}
	return out
}
