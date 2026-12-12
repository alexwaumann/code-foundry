package command

import (
	"cmp"
	"context"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/alexwaumann/code-foundry/internal/store/ember"
)

var taskRequestArg = ArgSpec{Name: "request", Type: String, Description: "Group a new task under this exact Ember request id (subtasks inherit it). For an existing task use ember request link first."}

func registerEmberRequests(r *Registry, d EmberDeps) error {
	id := ArgSpec{Name: "id", Type: String, Required: true, Positional: true, Description: "Exact id from ember request list"}
	search := []ArgSpec{
		{Name: "query", Type: String, Positional: true, Description: "Text to find, case insensitive"},
		{Name: "from", Type: String, Description: "Earliest local date (YYYY-MM-DD, inclusive)"},
		{Name: "to", Type: String, Description: "Latest local date (YYYY-MM-DD, inclusive)"},
		{Name: "limit", Type: Int, Default: "20", Description: "At most this many matches, 0 for all"},
	}
	read := func(name, title, desc string, args []ArgSpec) Command {
		return Command{
			Name: "ember.request." + name, Title: "Ember: " + title, Category: emberCategory, Description: desc, Args: args,
			NoPalette: true, NoKeybinding: true, NoIndex: true, ReadOnly: true,
			Run: func(ctx context.Context, c Context, a Args) (Result, error) {
				if err := emberRequestAccess(c, d.Ember); err != nil {
					return Result{}, err
				}
				filter, err := requestFilter(a)
				if err != nil {
					return Result{}, err
				}
				h, err := d.Ember.RequestHistory(ctx)
				if err != nil {
					return Result{}, emberErr("", err)
				}
				switch name {
				case "messages":
					return listRequestMessages(h.Messages, filter), nil
				case "list":
					return listRequests(h, filter), nil
				}
				return showRequest(h, a.String("id"), d.Now())
			},
		}
	}
	write := func(ctx context.Context, c Context, a Args) (Result, error) {
		if err := emberRequestAccess(c, d.Ember); err != nil {
			return Result{}, err
		}
		change := ember.RequestChange{ID: a.String("id"), Title: a.String("title"), TaskID: a.String("task"), ItemID: a.String("item"), Decision: a.Bool("decision")}
		req, err := d.Ember.RecordRequest(ctx, change)
		if err != nil {
			return Result{}, emberErr("", err)
		}
		return Result{Message: requestLine(req), JSON: req}, nil
	}
	return r.RegisterAll(
		emberRecall(d.Ember, search),
		read("messages", "Find User Messages", "Find delivered user messages in the resident chat by text and sent date, newest first. Includes item ids and any existing request.", search),
		read("list", "Find Requests", "Find requests by original date and text in titles, messages, decisions, tasks, workers, branches or outcomes. Most recently touched first.", search),
		read("show", "Show Request", "Show the original message, follow-ups, decisions, tasks and subtasks with workers, reports and outcomes.", []ArgSpec{id}),
		Command{
			Name: "ember.request.add", Title: "Ember: Add Request", Category: emberCategory,
			Description: "Start a private request at one delivered user message. Its item id becomes the request id.",
			NoPalette:   true, NoKeybinding: true, NoIndex: true, Page: PageState,
			Args: []ArgSpec{
				{Name: "id", Type: String, Required: true, Positional: true, Description: "Exact user item id from ember request messages"},
				{Name: "title", Type: String, Required: true, Positional: true, Description: "A short title, one line up to 200 bytes"},
			}, Run: write,
		},
		Command{
			Name: "ember.request.link", Title: "Ember: Link to Request", Category: emberCategory,
			Description: "Attach an existing task group or a later delivered user message. A task group belongs to one request.",
			NoPalette:   true, NoKeybinding: true, NoIndex: true, Page: PageState,
			Args: []ArgSpec{id,
				{Name: "task", Type: String, ID: EmberTaskID, Description: "Task id. A subtask links the whole parent group"},
				{Name: "item", Type: String, Description: "Exact follow-up item id from ember request messages"},
				{Name: "decision", Type: Bool, Description: "Mark the user message as a decision"},
			}, Run: write,
		},
	)
}

type requestSearch struct {
	query, from, to string
	limit           int
}

func requestFilter(a Args) (requestSearch, error) {
	f := requestSearch{query: strings.ToLower(strings.TrimSpace(a.String("query"))), from: a.String("from"), to: a.String("to"), limit: a.Int("limit")}
	for _, name := range []string{"from", "to"} {
		if raw := a.String(name); raw != "" {
			if _, err := time.Parse(time.DateOnly, raw); err != nil {
				return f, InvalidArg(name, "use a local date (YYYY-MM-DD)")
			}
		}
	}
	if f.to != "" && f.from > f.to {
		return f, InvalidArg("to", "end date precedes start date")
	}
	if f.limit < 0 {
		return f, InvalidArg("limit", "limit must be nonnegative")
	}
	return f, nil
}

func (f requestSearch) includes(at time.Time) bool {
	date := at.Local().Format(time.DateOnly)
	return f.from <= date && (f.to == "" || date <= f.to)
}

func (f requestSearch) matches(text ...string) bool {
	return slices.ContainsFunc(text, func(s string) bool { return strings.Contains(strings.ToLower(s), f.query) })
}

func messageLine(m ember.RequestMessage, brief bool) string {
	text := strings.Join(append([]string{m.Text}, m.Attachments...), "\n")
	if brief {
		text = truncateRunes(oneLineText(text), 200)
	}
	label := strings.TrimSpace(strings.Join([]string{m.Kind, m.RequestID, m.TaskID}, " "))
	if label != "" {
		label = " [" + label + "]"
	}
	return fmt.Sprintf("%s %s%s %s", m.At.Local().Format("2006-01-02 15:04"), m.ItemID, label, text)
}

func listRequestMessages(all []ember.RequestMessage, f requestSearch) Result {
	out := []ember.RequestMessage{}
	var lines []string
	for _, m := range slices.Backward(all) {
		if !f.includes(m.At) || !f.matches(m.Text, m.ItemID, m.TaskID, m.RequestID, strings.Join(m.Attachments, " ")) {
			continue
		}
		out = append(out, m)
		lines = append(lines, messageLine(m, true))
		if len(out) == f.limit {
			break
		}
	}
	return Result{Message: cmp.Or(strings.Join(lines, "\n"), "no matching user messages"), JSON: out}
}

func requestLine(r ember.Request) string {
	return fmt.Sprintf("%s %s %s · updated %s · tasks %s", r.CreatedAt.Local().Format(time.DateOnly), r.ID, r.Title,
		r.UpdatedAt.Local().Format("2006-01-02 15:04"), cmp.Or(strings.Join(r.TaskIDs, ", "), "none"))
}

func listRequests(h ember.RequestHistory, f requestSearch) Result {
	matched := map[string]bool{}
	if f.query != "" {
		for _, m := range h.Messages {
			if f.matches(m.Text, m.ItemID, strings.Join(m.Attachments, " ")) {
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
			if f.matches(t.ID, t.Title, t.Detail, t.Branch, t.Outcome, t.ThreadID) || t.Thread != nil && f.matches(t.Thread.Name, t.Thread.Report.Summary) {
				matched[owners[cmp.Or(t.ParentID, t.ID)]] = true
			}
		}
	}
	out := []ember.Request{}
	var lines []string
	for _, r := range h.Board.Requests {
		if !f.includes(r.CreatedAt) || !(matched[r.ID] || f.matches(r.ID, r.Title)) {
			continue
		}
		out = append(out, r)
		lines = append(lines, requestLine(r))
		if len(out) == f.limit {
			break
		}
	}
	return Result{Message: cmp.Or(strings.Join(lines, "\n"), "no matching requests"), JSON: out}
}

type EmberRequestDetail struct {
	ember.Request
	Messages []ember.RequestMessage `json:"messages"`
	Tasks    []EmberTaskView        `json:"tasks"`
}

func showRequest(h ember.RequestHistory, id string, now time.Time) (Result, error) {
	i := slices.IndexFunc(h.Board.Requests, func(r ember.Request) bool { return r.ID == id })
	if i < 0 {
		return Result{}, emberErr("id", fmt.Errorf("%w: no request %s", ember.ErrNotFound, id))
	}
	v := EmberRequestDetail{Request: h.Board.Requests[i], Tasks: []EmberTaskView{}}
	lines := []string{requestLine(v.Request)}
	for _, m := range h.Messages {
		if m.RequestID == id {
			v.Messages = append(v.Messages, m)
			lines = append(lines, messageLine(m, false))
		}
	}
	for _, t := range h.Board.Tasks {
		if slices.Contains(v.TaskIDs, cmp.Or(t.ParentID, t.ID)) {
			v.Tasks = append(v.Tasks, emberTaskView(t, h.Board.Tasks, now))
			lines = append(lines, formatEmberTask(t, h.Board.Tasks, now))
		}
	}
	return Result{Message: strings.Join(lines, "\n\n"), JSON: v}, nil
}
