package pageop

import (
	"context"
	"errors"
	"slices"
	"strings"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.OneShot(pageapi.ThreadItem, threadItem{d}) })
}

// threadItem is one item of a thread's log, whole.
type threadItem struct{ Deps }

func (threadItem) Normalize(a *pageapi.ThreadItemArgs) error {
	if a.Item == "" {
		return errors.New("name an item with item")
	}
	return needID(&a.ID)
}

func (p threadItem) Read(ctx context.Context, a pageapi.ThreadItemArgs) (pageapi.TranscriptItem, error) {
	it, err := p.Threads.Item(ctx, a.ID, a.Item)
	if errors.Is(err, thread.ErrItemGone) {
		return pageapi.TranscriptItem{}, &pageapi.Error{Code: pageapi.NotFound, Err: err}
	}
	if err != nil {
		return pageapi.TranscriptItem{}, storeError(err)
	}
	return transcriptItem(p.Threads.messages.Item(it), it.Kind, true), nil
}

// transcriptItem is m as a page gets it, whole or at the sizes of a page of the conversation.
func transcriptItem(m *v1.ThreadItem, kind thread.ItemKind, whole bool) pageapi.TranscriptItem {
	out := pageapi.TranscriptItem{
		ID: m.GetId(), Ordinal: int(m.GetOrdinal()), ParentToolUseID: m.GetParentToolUseId(),
		CreatedAt: timeOf(m.GetCreatedAt()), UpdatedAt: timeOf(m.GetUpdatedAt()), Streaming: m.GetStreaming(),
	}
	for k, stored := range itemKinds {
		if stored == kind {
			out.Kind = k
		}
	}
	text := func(s string, most int) string {
		if whole {
			return s
		}
		s, shorter := cut(s, most)
		out.Cut = out.Cut || shorter
		return s
	}
	switch p := m.GetPayload().(type) {
	case *v1.ThreadItem_UserMessage:
		u := p.UserMessage
		out.Text = text(u.GetText(), maxItemText)
		out.Message = &pageapi.TranscriptMessage{
			Origin: named[pageapi.MessageOrigin](u.GetOrigin()), Attachments: orEmpty(u.GetAttachments()), ComposerText: text(u.GetComposerText(), maxItemText),
			SentBy: u.GetSentByThreadId(), SenderRelation: named[pageapi.ThreadRelation](u.GetSenderRelation()), Reply: named[pageapi.ReplyMark](u.GetReply()),
			Delivery: named[pageapi.MessageDelivery](u.GetDelivery()), ReadAt: timeOf(u.GetReadAt()), WakeTitle: u.GetWakeTitle(),
			Wake: text(u.GetWakeJson(), maxToolText), ResumeNote: u.GetResumeNote(), SeedPrefix: text(u.GetSeedPrefix(), maxToolText),
		}
	case *v1.ThreadItem_AssistantText:
		out.Text, out.APIError = text(p.AssistantText.GetText(), maxItemText), p.AssistantText.GetApiError()
	case *v1.ThreadItem_Thinking:
		out.Text = text(p.Thinking.GetText(), maxItemText)
	case *v1.ThreadItem_ToolCall:
		t := p.ToolCall
		out.Tool = &pageapi.TranscriptTool{
			ToolUseID: t.GetToolUseId(), Name: t.GetName(), Status: named[pageapi.ToolCallStatus](t.GetStatus()),
			Input: text(t.GetInputJson(), maxToolText), Output: text(t.GetOutput(), maxToolText), HasResult: t.GetResultJson() != "",
		}
		if whole {
			out.Tool.Result = t.GetResultJson()
		}
	case *v1.ThreadItem_Permission, *v1.ThreadItem_Question:
		r := requestOf(m)
		out.Request = &pageapi.TranscriptRequest{
			ThreadRequest: threadRequest(m, whole), State: named[pageapi.ThreadRequestState](r.GetState()), Decision: closed[pageapi.RequestDecision](r.GetDecision()), Message: r.GetMessage(),
			Answers: []pageapi.QuestionAnswer{},
		}
		out.Cut = out.Request.InputCut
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
		out.Text = text(p.Error.GetText(), maxItemText)
	case *v1.ThreadItem_Compaction:
		c := p.Compaction
		out.Text = text(c.GetSummary(), maxItemText)
		out.Compaction = &pageapi.Compaction{Trigger: closed[pageapi.CompactionTrigger](c.GetTrigger()), Before: int(c.GetPreTokens()), After: int(c.GetPostTokens())}
	case *v1.ThreadItem_CommandOutput:
		out.Text = text(p.CommandOutput.GetText(), maxItemText)
	case *v1.ThreadItem_Note:
		out.Text = text(p.Note.GetText(), maxItemText)
		out.Note = &pageapi.TranscriptNote{CreatedBy: p.Note.GetCreatedBy()}
		if s := p.Note.GetSent(); s != nil {
			out.Note.Sent = &pageapi.ThreadMessageSent{
				ToThreadID: s.GetToThreadId(), ToName: s.GetToName(), Relation: named[pageapi.ThreadRelation](s.GetRelation()), Reply: named[pageapi.ReplyMark](s.GetReply()),
				ItemID: s.GetItemId(), Ordinal: int(s.GetOrdinal()), RepliedAt: timeOf(s.GetRepliedAt()), ReplyItemID: s.GetReplyItemId(), Unanswered: s.GetUnanswered(),
			}
		}
	case *v1.ThreadItem_Html:
		h := p.Html
		out.HTML = &pageapi.TranscriptHTML{
			Path: h.GetPath(), BaseDir: h.GetBaseDir(), Title: h.GetTitle(), Description: h.GetDescription(), Icon: h.GetIcon(),
		}
		if whole {
			out.HTML.Markup, out.HTML.Thumbnail = h.GetMarkup(), h.GetThumbnail()
		} else {
			out.Cut = h.GetMarkup() != "" || h.GetThumbnail() != ""
		}
	case *v1.ThreadItem_Theme:
		t := p.Theme
		out.Theme = &pageapi.TranscriptTheme{
			ID: t.GetTheme().GetId(), Name: t.GetTheme().GetName(), Applied: t.GetApplied(), Previous: t.GetPrevious(),
			PreviousVersion: t.GetPreviousVersion(), PreviousGone: t.GetPreviousGone(),
		}
	}
	return out
}
