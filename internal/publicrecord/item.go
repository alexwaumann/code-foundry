package publicrecord

import (
	"encoding/json"
	"path/filepath"
	"slices"
	"strings"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// The sizes of an item in a page of a conversation. Everything else in an item is short, but
// for what the tools were given and returned, which can be whole files.
const (
	MaxItemText = 32 << 10
	MaxToolText = 4 << 10
)

// itemKind is the kind of item that m is.
func itemKind(m *v1.ThreadItem) pageapi.TranscriptItemKind {
	switch m.GetPayload().(type) {
	case *v1.ThreadItem_UserMessage:
		return pageapi.ItemUserMessage
	case *v1.ThreadItem_AssistantText:
		return pageapi.ItemAssistantText
	case *v1.ThreadItem_Thinking:
		return pageapi.ItemThinking
	case *v1.ThreadItem_ToolCall:
		return pageapi.ItemToolCall
	case *v1.ThreadItem_Permission:
		return pageapi.ItemPermission
	case *v1.ThreadItem_Question:
		return pageapi.ItemQuestion
	case *v1.ThreadItem_TurnEnd:
		return pageapi.ItemTurnEnd
	case *v1.ThreadItem_Error:
		return pageapi.ItemError
	case *v1.ThreadItem_Compaction:
		return pageapi.ItemCompaction
	case *v1.ThreadItem_CommandOutput:
		return pageapi.ItemCommandOutput
	case *v1.ThreadItem_Note:
		return pageapi.ItemNote
	case *v1.ThreadItem_Html:
		if m.GetHtml().GetMarkup() != "" {
			return pageapi.ItemVisual
		}
		return pageapi.ItemArtifact
	case *v1.ThreadItem_Theme:
		return pageapi.ItemTheme
	case *v1.ThreadItem_Changes:
		return pageapi.ItemChanges
	}
	return ""
}

// Cut is the start of s, at most most bytes of it and no half character.
func Cut(s string, most int) (string, bool) {
	if len(s) <= most {
		return s, false
	}
	return strings.ToValidUTF8(s[:most], ""), true
}

// orEmpty is list, [] for none.
func orEmpty[T any](list []T) []T {
	if list == nil {
		return []T{}
	}
	return list
}

// Item is m as a page gets it, whole or at the sizes of a page of the conversation.
func Item(m *v1.ThreadItem, whole bool) pageapi.TranscriptItem {
	out := pageapi.TranscriptItem{
		ID: m.GetId(), Ordinal: int(m.GetOrdinal()), ParentToolUseID: m.GetParentToolUseId(),
		CreatedAt: Time(m.GetCreatedAt()), UpdatedAt: Time(m.GetUpdatedAt()), Streaming: m.GetStreaming(),
	}
	out.Kind = itemKind(m)
	text := func(s string, most int) string {
		if whole {
			return s
		}
		s, shorter := Cut(s, most)
		out.Truncated = out.Truncated || shorter
		return s
	}
	switch p := m.GetPayload().(type) {
	case *v1.ThreadItem_UserMessage:
		u := p.UserMessage
		out.Text = text(u.GetText(), MaxItemText)
		out.Message = &pageapi.TranscriptMessage{
			Origin: Named[pageapi.MessageOrigin](u.GetOrigin()), Attachments: orEmpty(u.GetAttachments()), ComposerText: text(u.GetComposerText(), MaxItemText),
			SentBy: u.GetSentByThreadId(), SenderRelation: Named[pageapi.ThreadRelation](u.GetSenderRelation()), Reply: Named[pageapi.ReplyMark](u.GetReply()),
			Delivery: Named[pageapi.MessageDelivery](u.GetDelivery()), ReadAt: Time(u.GetReadAt()), WakeTitle: u.GetWakeTitle(),
			Wake: text(u.GetWakeJson(), MaxToolText), ResumeNote: u.GetResumeNote(), SeedPrefix: text(u.GetSeedPrefix(), MaxToolText),
		}
	case *v1.ThreadItem_AssistantText:
		out.Text, out.APIError = text(p.AssistantText.GetText(), MaxItemText), p.AssistantText.GetApiError()
	case *v1.ThreadItem_Thinking:
		out.Text = text(p.Thinking.GetText(), MaxItemText)
	case *v1.ThreadItem_ToolCall:
		t := p.ToolCall
		out.Tool = &pageapi.TranscriptTool{
			ToolUseID: t.GetToolUseId(), Name: t.GetName(), State: Named[pageapi.ToolCallState](t.GetStatus()),
			Input: text(t.GetInputJson(), MaxToolText), Output: text(t.GetOutput(), MaxToolText), HasResult: t.GetResultJson() != "",
		}
		if whole {
			out.Tool.Result = t.GetResultJson()
		}
	case *v1.ThreadItem_Permission, *v1.ThreadItem_Question:
		r := RequestOf(m)
		out.Request = &pageapi.TranscriptRequest{
			ThreadRequest: Request(m, whole), State: Named[pageapi.ThreadRequestState](r.GetState()), Decision: Closed[pageapi.RequestDecision](r.GetDecision()), Message: r.GetMessage(),
			Answers: []pageapi.QuestionAnswer{},
		}
		out.Truncated = out.Request.InputTruncated
		for question, answer := range r.GetAnswers() {
			out.Request.Answers = append(out.Request.Answers, pageapi.QuestionAnswer{Question: question, Answer: answer})
		}
		slices.SortFunc(out.Request.Answers, func(a, b pageapi.QuestionAnswer) int { return strings.Compare(a.Question, b.Question) })
	case *v1.ThreadItem_TurnEnd:
		t := p.TurnEnd
		out.Turn = &pageapi.TranscriptTurn{
			Subtype: t.GetSubtype(), Failed: t.GetIsError(), Interrupted: t.GetInterrupted(), StopReason: t.GetStopReason(), TerminalReason: t.GetTerminalReason(),
			DurationMS: int(t.GetDurationMs()), Steps: int(t.GetNumTurns()), Model: t.GetModel(), CostUSD: t.TurnCostUsd, SessionCostUSD: t.GetCostUsd(), Errors: orEmpty(t.GetErrors()),
			Usage: pageapi.ThreadTokens{Input: int(t.GetInputTokens()), Output: int(t.GetOutputTokens()), CacheRead: int(t.GetCacheReadTokens()), CacheWrite: int(t.GetCacheWriteTokens())},
		}
	case *v1.ThreadItem_Error:
		out.Text = text(p.Error.GetText(), MaxItemText)
	case *v1.ThreadItem_Compaction:
		c := p.Compaction
		out.Text = text(c.GetSummary(), MaxItemText)
		out.Compaction = &pageapi.Compaction{Trigger: Closed[pageapi.CompactionTrigger](c.GetTrigger()), Before: int(c.GetPreTokens()), After: int(c.GetPostTokens())}
	case *v1.ThreadItem_CommandOutput:
		out.Text = text(p.CommandOutput.GetText(), MaxItemText)
	case *v1.ThreadItem_Note:
		out.Text = text(p.Note.GetText(), MaxItemText)
		out.Note = &pageapi.TranscriptNote{CreatedBy: p.Note.GetCreatedBy()}
		if s := p.Note.GetSent(); s != nil {
			out.Note.Sent = &pageapi.ThreadMessageSent{
				ToThreadID: s.GetToThreadId(), ToName: s.GetToName(), Relation: Named[pageapi.ThreadRelation](s.GetRelation()), Reply: Named[pageapi.ReplyMark](s.GetReply()),
				ItemID: s.GetItemId(), Ordinal: int(s.GetOrdinal()), RepliedAt: Time(s.GetRepliedAt()), ReplyItemID: s.GetReplyItemId(), Unanswered: s.GetUnanswered(),
			}
		}
	case *v1.ThreadItem_Html:
		if h := p.Html; h.GetMarkup() == "" {
			out.Artifact = artifactCard(h)
		} else {
			out.Visual, out.Truncated = &pageapi.TranscriptVisual{Title: h.GetTitle()}, !whole
			if whole {
				out.Visual.Markup = h.GetMarkup()
			}
		}
	case *v1.ThreadItem_Theme:
		t := p.Theme
		out.Theme = &pageapi.TranscriptTheme{
			ID: t.GetTheme().GetId(), Name: t.GetTheme().GetName(), Applied: t.GetApplied(), Previous: t.GetPrevious(),
			PreviousVersion: t.GetPreviousVersion(), PreviousGone: t.GetPreviousGone(), UndoID: t.GetUndoId(), Undone: t.GetUndone(),
		}
	case *v1.ThreadItem_Changes:
		out.Changes = transcriptChanges(p.Changes)
	}
	return out
}

// transcriptChanges is a changes item as a page has it.
func transcriptChanges(c *v1.ChangesItem) *pageapi.TranscriptChanges {
	out := &pageapi.TranscriptChanges{Entries: make([]pageapi.TranscriptChange, 0, len(c.GetEntries())), Dropped: int(c.GetDropped())}
	for _, e := range c.GetEntries() {
		out.Entries = append(out.Entries, pageapi.TranscriptChange{UndoID: e.GetUndoId(), Command: e.GetCommand(), Label: e.GetLabel(), Loses: e.GetLoses(),
			Page: e.GetPage(), MadeAt: Time(e.GetMadeAt()), ExpiresAt: Time(e.GetExpiresAt()), Undone: e.GetUndone(), Note: e.GetNote()})
	}
	return out
}

// artifactCard is the card of an artifact. One from before artifacts had records is of a page.
func artifactCard(h *v1.HtmlItem) *pageapi.TranscriptArtifact {
	out := &pageapi.TranscriptArtifact{
		ArtifactID: h.GetArtifactId(), Kind: Named[pageapi.ArtifactKind](h.GetKind()), Title: h.GetTitle(), Description: h.GetDescription(), Icon: h.GetIcon(),
		Files: slices.Clone(h.GetFiles()),
	}
	if out.Kind == "" {
		out.Kind = pageapi.ArtifactPage
	}
	if len(out.Files) == 0 {
		path := h.GetPath()
		if !filepath.IsAbs(path) {
			path = filepath.Join(h.GetBaseDir(), path)
		}
		out.Files = []string{path}
	}
	return out
}

// RequestOf is the permission or the question that it is, nil for any other item.
func RequestOf(it *v1.ThreadItem) *v1.ThreadRequestItem {
	if q := it.GetQuestion(); q != nil {
		return q
	}
	return it.GetPermission()
}

// Request is what it asks of the user, all of it or at the sizes of a list.
func Request(it *v1.ThreadItem, whole bool) pageapi.ThreadRequest {
	r := RequestOf(it)
	out := pageapi.ThreadRequest{
		RequestID: r.GetRequestId(), Kind: pageapi.RequestPermission, Tool: r.GetToolName(), ToolUseID: r.GetToolUseId(), DisplayName: r.GetDisplayName(),
		Title: r.GetTitle(), Description: r.GetDescription(), Input: r.GetInputJson(), BlockedPath: r.GetBlockedPath(), Reason: r.GetDecisionReason(),
		AllowForSession: r.GetSuggestionsJson() != "", AgentID: r.GetAgentId(), Suggestions: Suggestions(r.GetSuggestionsJson()),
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
		out.Input, input = Cut(out.Input, MaxToolText)
		out.Plan, plan = Cut(out.Plan, MaxItemText)
		out.InputTruncated = input || plan
	}
	if a := r.GetApp(); a != nil {
		out.AllowForSession, out.Suggestions = a.GetInThread(), []pageapi.PermissionChange{}
		out.App = &pageapi.AppRequest{Action: a.GetAction(), Summary: a.GetSummary(), Note: a.GetNote(), AllowLabel: a.GetAllowLabel(), DenyLabel: a.GetDenyLabel(), Danger: a.GetDanger(), InThread: a.GetInThread()}
	}
	if u := r.GetPassedUp(); u != nil {
		out.PassedUp = &pageapi.PassedUpRequest{ThreadID: u.GetFromThreadId(), Name: u.GetFromName(), ThreadAsk: u.GetThreadAsk(), Assuming: u.GetAssuming(), ByApp: u.GetByApp()}
	}
	return out
}

// Pending is what thread id, called name, waits for the user to answer: it, a request that is
// pending, as thread.list lists it. summary is it in one line.
func Pending(id, name, summary string, it *v1.ThreadItem) pageapi.PendingRequest {
	return pageapi.PendingRequest{
		ThreadID: id, ThreadName: name, ItemID: it.GetId(), CreatedAt: Time(it.GetCreatedAt()), Summary: summary, ThreadRequest: Request(it, false),
	}
}

// planTool is the tool with which Claude asks to have its plan approved.
const planTool = "ExitPlanMode"
