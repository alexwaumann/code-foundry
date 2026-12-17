package ember

import (
	"encoding/base64"
	"errors"
	"fmt"
	"slices"
	"strconv"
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

// ErrGoneAfter: a search goes on after a message that is no longer in the chat.
var ErrGoneAfter = errors.New("that message is not in the chat now: start again without after")

// MessagesAfter are the messages of all, in chat order, that are older than the one with the
// item id after: a page of a search newest first goes on with them. All of them without after.
func MessagesAfter(all []RequestMessage, after string) ([]RequestMessage, error) {
	if after == "" {
		return all, nil
	}
	i := slices.IndexFunc(all, func(m RequestMessage) bool { return m.ItemID == after })
	if i < 0 {
		return nil, ErrGoneAfter
	}
	return all[:i], nil
}

// Next is where a page of records newest first that ends with e goes on: its time and what
// tells it from others of that time, not to be read.
func (e Evidence) Next() string {
	return base64.RawURLEncoding.EncodeToString(fmt.Appendf(nil, "%d %s", e.At.UnixNano(), e.key()))
}

func (e Evidence) key() string {
	return fmt.Sprintf("%s/%s/%s/%d", e.Kind, e.ItemID, e.TaskID, e.Version)
}

// EvidenceAfter are the records of all, newest first as Recall gives them, that come after the
// one that after is the Next of. If that one moved, as a task does when it changes, they are
// those older than it was.
func EvidenceAfter(all []Evidence, after string) ([]Evidence, error) {
	if after == "" {
		return all, nil
	}
	text, err := base64.RawURLEncoding.DecodeString(after)
	nanos, key, ok := strings.Cut(string(text), " ")
	n, perr := strconv.ParseInt(nanos, 10, 64)
	if err != nil || !ok || perr != nil {
		return nil, fmt.Errorf("%w: after is not a next that a recall gave", ErrInvalidArgument)
	}
	at := time.Unix(0, n)
	if i := slices.IndexFunc(all, func(e Evidence) bool { return e.At.Equal(at) && e.key() == key }); i >= 0 {
		return all[i+1:], nil
	}
	return slices.DeleteFunc(slices.Clone(all), func(e Evidence) bool { return !e.At.Before(at) }), nil
}
