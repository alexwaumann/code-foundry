package publicrecord

import (
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// ItemKind is the kind of a stored item as a page has it, "" for one that a later version of the
// app stored.
func ItemKind(it thread.Item) pageapi.TranscriptItemKind {
	if it.Kind == thread.KindHTML {
		if it.HTML != nil && it.HTML.Markup != "" {
			return pageapi.ItemVisual
		}
		return pageapi.ItemArtifact
	}
	return itemKinds[it.Kind]
}

var itemKinds = map[thread.ItemKind]pageapi.TranscriptItemKind{
	thread.KindUserMessage: pageapi.ItemUserMessage, thread.KindAssistantText: pageapi.ItemAssistantText, thread.KindThinking: pageapi.ItemThinking,
	thread.KindToolCall: pageapi.ItemToolCall, thread.KindPermission: pageapi.ItemPermission, thread.KindQuestion: pageapi.ItemQuestion,
	thread.KindTurnEnd: pageapi.ItemTurnEnd, thread.KindError: pageapi.ItemError, thread.KindCompaction: pageapi.ItemCompaction,
	thread.KindCommandOutput: pageapi.ItemCommandOutput, thread.KindNote: pageapi.ItemNote, thread.KindTheme: pageapi.ItemTheme,
	thread.KindChanges: pageapi.ItemChanges,
}
