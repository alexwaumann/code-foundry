package ember

import (
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"
)

// Search narrows what is on record with Ember, by day and by text in any case.
type Search struct {
	Query string
	// From and To are the first and the last day, as YYYY-MM-DD in local time, "" for none.
	From, To string
	// Limit is at most how many, 0 for all.
	Limit int
}

// Check says which of the fields is wrong, and how.
func (f Search) Check() (field string, err error) {
	for _, d := range []struct{ name, day string }{{"from", f.From}, {"to", f.To}} {
		if d.day != "" {
			if _, err := time.Parse(time.DateOnly, d.day); err != nil {
				return d.name, errors.New("use a local date (YYYY-MM-DD)")
			}
		}
	}
	if f.To != "" && f.From > f.To {
		return "to", errors.New("end date precedes start date")
	}
	if f.Limit < 0 {
		return "limit", errors.New("limit must be nonnegative")
	}
	return "", nil
}

// Includes reports whether at is on one of the days.
func (f Search) Includes(at time.Time) bool {
	day := at.Local().Format(time.DateOnly)
	return f.From <= day && (f.To == "" || day <= f.To)
}

// Matches reports whether one of the texts has the query in it.
func (f Search) Matches(text ...string) bool {
	query := strings.ToLower(strings.TrimSpace(f.Query))
	return slices.ContainsFunc(text, func(s string) bool { return strings.Contains(strings.ToLower(s), query) })
}

// Messages are those of all that match, the newest first. all is in chat order.
func (f Search) Messages(all []RequestMessage) (out []RequestMessage, more bool) {
	out = []RequestMessage{}
	for _, m := range slices.Backward(all) {
		if !f.Includes(m.At) || !f.Matches(m.Text, m.ItemID, m.TaskID, m.RequestID, strings.Join(m.Attachments, " ")) {
			continue
		}
		if f.Limit > 0 && len(out) == f.Limit {
			return out, true
		}
		out = append(out, m)
	}
	return out, false
}

// Evidence are those of all that match, in their order. One has to have every word of the query,
// in its Label or its text.
func (f Search) Evidence(all []Evidence) (out []Evidence, more bool) {
	out = []Evidence{}
	words := strings.Fields(strings.ToLower(f.Query))
	for _, e := range all {
		if !f.Includes(e.At) {
			continue
		}
		if len(words) > 0 {
			text := strings.ToLower(e.Label() + "\n" + e.FullText())
			if slices.ContainsFunc(words, func(w string) bool { return !strings.Contains(text, w) }) {
				continue
			}
		}
		if f.Limit > 0 && len(out) == f.Limit {
			return out, true
		}
		out = append(out, e)
	}
	return out, false
}

// Label says what e is and what it belongs to, in one line.
func (e Evidence) Label() string {
	label := e.Kind
	if e.ItemID != "" {
		label += " " + e.ItemID
	}
	if e.RequestID != "" {
		label += fmt.Sprintf(" · request %s %q", e.RequestID, e.RequestTitle)
	}
	if e.TaskID != "" {
		label += " · cf-task://" + e.TaskID
		if e.Version != 0 {
			label += fmt.Sprintf(" v%d", e.Version)
		}
		if e.TaskTitle != "" {
			label += fmt.Sprintf(" %q", e.TaskTitle)
		}
		if e.State != "" {
			label += " [" + e.State + "]"
		}
		if e.Branch != "" {
			label += " · " + e.Branch
		}
	}
	return label
}

// FullText is the text with a task's detail before it.
func (e Evidence) FullText() string {
	if e.Detail != "" {
		return e.Detail + " · " + e.Text
	}
	return e.Text
}
