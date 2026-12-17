package ember

import (
	"cmp"
	"strings"
)

// Requests are those of h's requests that match, the most recently touched first, as the board
// has them. A request matches by its id or title, by one of its messages, or by one of its tasks
// with their pieces: a task's id, title, detail, branch or outcome, or its thread's id, name or
// report.
func (f Search) Requests(h RequestHistory) (out []Request, more bool) {
	matched := map[string]bool{}
	if strings.TrimSpace(f.Query) != "" {
		for _, m := range h.Messages {
			if f.Matches(m.Text, m.ItemID, strings.Join(m.Attachments, " ")) {
				matched[m.RequestID] = true
			}
		}
		owners := map[string]string{}
		for _, r := range h.Board.Requests {
			for _, id := range r.TaskIDs {
				owners[id] = r.ID
			}
		}
		for _, t := range h.Board.Tasks {
			if f.Matches(t.ID, t.Title, t.Detail, t.Branch, t.Outcome, t.ThreadID) || t.Thread != nil && f.Matches(t.Thread.Name, t.Thread.Report.Summary) {
				matched[owners[cmp.Or(t.ParentID, t.ID)]] = true
			}
		}
	}
	out = []Request{}
	for _, r := range h.Board.Requests {
		if !f.Includes(r.CreatedAt) || !(matched[r.ID] || f.Matches(r.ID, r.Title)) {
			continue
		}
		if f.Limit > 0 && len(out) == f.Limit {
			return out, true
		}
		out = append(out, r)
	}
	return out, false
}
