package ember

import (
	"cmp"
	"context"
	"fmt"
	"maps"
	"slices"
	"strings"
	"time"

	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

// Evidence identifies the original record. A nearby reply or answered
// question is context only, never an implicit member of a request.
type Evidence struct {
	At           time.Time `json:"at"`
	Kind         string    `json:"kind"`
	Text         string    `json:"text"`
	ItemID       string    `json:"itemId,omitempty"`
	RequestID    string    `json:"requestId,omitempty"`
	RequestTitle string    `json:"requestTitle,omitempty"`
	TaskID       string    `json:"taskId,omitempty"`
	TaskTitle    string    `json:"taskTitle,omitempty"`
	State        string    `json:"state,omitempty"`
	Detail       string    `json:"detail,omitempty"`
	Branch       string    `json:"branch,omitempty"`
	Version      uint32    `json:"version,omitempty"`
}

type RecallHistory struct {
	Entries []Evidence `json:"entries"`
	Warning string     `json:"warning,omitempty"`
}

// Recall reads the resident's log and explicit links from one snapshot.
// Around a known item, return only its neighbors in conversation order.
func (s *Store) Recall(ctx context.Context, around string) (RecallHistory, error) {
	h, items, err := s.requestHistory(ctx)
	if err != nil {
		return RecallHistory{}, err
	}
	titles, owners := map[string]string{}, map[string]string{}
	for _, r := range h.Board.Requests {
		titles[r.ID] = r.Title
		for _, id := range r.TaskIDs {
			owners[id] = r.ID
		}
	}
	chat := recalledChat(items, h.Messages, titles)
	if around != "" {
		i := slices.IndexFunc(chat, func(e Evidence) bool { return e.ItemID == around })
		if i < 0 {
			return RecallHistory{}, fmt.Errorf("%w: no visible Ember chat item %s", ErrNotFound, around)
		}
		return RecallHistory{Entries: chat[max(0, i-2):min(len(chat), i+3)]}, nil
	}

	versions, err := s.versionSummaries(ctx, "")
	if ctx.Err() != nil {
		return RecallHistory{}, ctx.Err()
	}
	slices.Reverse(chat) // newest first even for messages with identical timestamps
	out := RecallHistory{Entries: chat}
	if err != nil {
		out.Warning = "Saved task versions unavailable. Results may be incomplete."
	}
	tasks := make(map[string]Task)
	for _, t := range h.Board.Tasks {
		tasks[t.ID] = t
		id := owners[cmp.Or(t.ParentID, t.ID)]
		e := Evidence{Kind: "task", At: t.UpdatedAt, RequestID: id, RequestTitle: titles[id], TaskID: t.ID, TaskTitle: t.Title, Branch: t.Branch,
			State: t.State.String(), Detail: t.Detail, Text: t.Outcome}
		out.Entries = append(out.Entries, e)
		if w := t.Thread; w != nil && w.Report.Status != thread.ReportNone {
			out.Entries = append(out.Entries, Evidence{Kind: "report", At: w.Report.At, RequestID: id, RequestTitle: titles[id], TaskID: t.ID, TaskTitle: t.Title,
				Text: fmt.Sprintf("%s %s [%s] %s", w.ID, w.Name, w.Report.Status, w.Report.Summary)})
		}
	}
	for _, v := range versions {
		t, ok := tasks[v.TaskID]
		if !ok || (t.State == StateDone && v.UpdatedAtMs == t.UpdatedAt.UnixMilli() && t.Outcome == v.Outcome && t.Branch == v.Branch) {
			continue // the current task already supplies this outcome
		}
		id := owners[cmp.Or(t.ParentID, t.ID)]
		out.Entries = append(out.Entries, Evidence{Kind: "version", At: time.UnixMilli(v.UpdatedAtMs), RequestID: id, RequestTitle: titles[id],
			TaskID: v.TaskID, TaskTitle: v.Title, Branch: v.Branch, Version: v.Version, Text: v.Outcome})
	}
	slices.SortStableFunc(out.Entries, func(a, b Evidence) int { return b.At.Compare(a.At) })
	return out, nil
}

func recalledChat(items []thread.Item, messages []RequestMessage, titles map[string]string) []Evidence {
	byItem := make(map[string]RequestMessage, len(messages))
	for _, m := range messages {
		byItem[m.ItemID] = m
	}
	out := []Evidence{}
	visitTurns(items, func(turn []*thread.Item, finished bool) {
		first := len(turn)
		if finished {
			first = replyStart(turn)
		}
		woke := wakeTurn(turn)
		for i, it := range turn {
			if it.ID == "" || it.Streaming {
				continue
			}
			e := Evidence{ItemID: it.ID, At: it.CreatedAt}
			switch it.Kind {
			case thread.KindUserMessage:
				m, ok := byItem[it.ID]
				if !ok {
					continue
				}
				e.Kind, e.RequestID, e.RequestTitle, e.TaskID = cmp.Or(m.Kind, "user"), m.RequestID, titles[m.RequestID], m.TaskID
				e.Text = strings.Join(append([]string{m.Text}, m.Attachments...), "\n")
			case thread.KindAssistantText:
				if i < first || !visibleReply(it, woke) {
					continue
				}
				e.Kind, e.Text = "reply", it.Text
			case thread.KindQuestion:
				r := it.Request
				if r == nil || r.AgentID != "" || r.State != thread.RequestAllowed || len(r.Answers) == 0 {
					continue
				}
				var lines []string
				for _, q := range slices.Sorted(maps.Keys(r.Answers)) {
					lines = append(lines, q+" — "+r.Answers[q])
				}
				e.Kind, e.At, e.Text = "answer", latest(it.CreatedAt, it.UpdatedAt), strings.Join(lines, "\n")
			default:
				continue
			}
			out = append(out, e)
		}
	})
	return out
}
