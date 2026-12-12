package ember

import (
	"strings"
	"time"

	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

// visibleMessages follows the default chat fold (gui lib/threadTimeline.buildTurns
// and lib/ember.buildEmberRows). A steer belongs to the open turn. Decide what was
// visible before applying since, as even the turn's opener may predate the cutoff.
func visibleMessages(items []thread.Item, since time.Time) []Message {
	var out, queued []Message
	var turn []*thread.Item
	var failed bool
	for i := range items {
		it := &items[i]
		switch {
		case it.ParentToolUseID != "" || it.Cancelled:
			continue
		case it.Queued:
			queued = appendUser(queued, it, since) // the timeline draws unread messages last
			continue
		case it.Unsent && len(turn) == 0:
			out = appendUser(out, it, since) // a standalone row, no turn
			continue
		case it.Kind == thread.KindTurnEnd:
			out = appendTurn(out, turn, true, since)
			turn, failed = turn[:0], false
			continue
		case failed && it.Kind == thread.KindUserMessage && !it.Unsent:
			// A failed process may have left no turn end before the next message.
			out = appendTurn(out, turn, false, since)
			turn = turn[:0]
		}
		if len(turn) == 0 {
			switch it.Kind {
			case thread.KindNote, thread.KindError, thread.KindHTML, thread.KindTheme, thread.KindCommandOutput:
				continue // between turns, these don't open one
			}
		}
		if it.Kind != thread.KindNote && !it.Unsent {
			failed = it.Kind == thread.KindError || it.APIError
		}
		turn = append(turn, it)
	}
	out = appendTurn(out, turn, false, since)
	return append(out, queued...)
}

// A message from another thread also has OriginUser. Keep only the user's own.
func appendUser(out []Message, it *thread.Item, since time.Time) []Message {
	if it.Origin != thread.OriginUser || it.SentBy != "" || it.Streaming || !it.CreatedAt.After(since) || strings.TrimSpace(it.Text) == "" {
		return out
	}
	m := Message{At: it.CreatedAt, User: true, Text: it.Text}
	if deliveredUser(*it) {
		m.ItemID = it.ID
	}
	return append(out, m)
}

// appendTurn keeps the user's own rows and joins consecutive reply blocks, stamped
// at the first retained block. A running turn still shows all its settled texts.
func appendTurn(out []Message, turn []*thread.Item, finished bool, since time.Time) []Message {
	first := 0
	if finished {
		first = replyStart(turn)
	}
	// lib/ember.wokeBy looks only at consecutive opening messages, never steers.
	woke := false
	for _, it := range turn {
		if it.Kind != thread.KindUserMessage || it.Unsent {
			break
		}
		woke = it.Origin == thread.OriginWake
		if !woke {
			break
		}
	}
	lastReply := false
	for i, it := range turn {
		switch it.Kind {
		case thread.KindUserMessage:
			lastReply = false
			out = appendUser(out, it, since)
		case thread.KindAssistantText:
			if i < first || it.APIError || it.Streaming || !it.CreatedAt.After(since) {
				continue
			}
			if strings.TrimSpace(it.Text) == "" || (woke && nothingNew(it.Text)) {
				continue
			}
			if lastReply {
				out[len(out)-1].Text += "\n\n" + it.Text
			} else {
				out = append(out, Message{At: it.CreatedAt, Text: it.Text})
				lastReply = true
			}
		}
	}
	return out
}

// replyStart mirrors markFinal and turnReply. The trailing texts are the answer,
// through thinking and system notes. If work or a steer came last, only the last
// text stays. Use positions because distinct blocks can have identical words.
func replyStart(turn []*thread.Item) int {
	first, last := 0, -1
	tools := make(map[string]bool)
	for i, it := range turn {
		switch it.Kind {
		case thread.KindAssistantText:
			if !it.APIError {
				last = i
				continue
			}
		case thread.KindThinking, thread.KindNote:
			continue
		case thread.KindToolCall:
			if it.Tool != nil {
				if it.Tool.Name == "AskUserQuestion" {
					continue // workNodes shows the question row instead
				}
				tools[it.Tool.ToolUseID] = true
			}
		case thread.KindPermission:
			if it.Request != nil && it.Request.ToolUseID != "" && tools[it.Request.ToolUseID] {
				continue // drawn on its tool
			}
		}
		first = i + 1
	}
	if last >= 0 && last < first {
		return last
	}
	return first
}

// nothingNew matches lib/workerRuns.isNothingNew on a whole, settled text block.
func nothingNew(text string) bool {
	text = strings.TrimSuffix(strings.TrimPrefix(strings.TrimSpace(text), "`"), "`")
	return strings.EqualFold(strings.TrimSpace(strings.TrimSuffix(text, ".")), thread.NothingNew)
}
