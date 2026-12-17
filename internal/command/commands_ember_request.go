package command

import (
	"cmp"
	"context"
	"fmt"
	"reflect"
	"slices"
	"strings"
	"time"

	"github.com/alexwaumann/code-foundry/internal/publicrecord"
	"github.com/alexwaumann/code-foundry/internal/store/ember"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

var taskRequestArg = ArgSpec{Name: "request", Type: String, Description: "Group a new task under this exact Ember request id (subtasks inherit it). For an existing task use ember request link first."}

func registerEmberRequests(r *Registry, d EmberDeps) error {
	id := ArgSpec{Name: "id", Type: String, Required: true, Positional: true, Description: "Exact id from ember request list"}
	search := []ArgSpec{
		{Name: "query", Type: String, Positional: true, Description: "Text to find, case insensitive"},
		{Name: "from", Type: String, Description: "Earliest local date (YYYY-MM-DD, inclusive)"},
		{Name: "to", Type: String, Description: "Latest local date (YYYY-MM-DD, inclusive)"},
		{Name: "limit", Type: Int, Default: "20", Description: "At most this many matches, up to 200"},
	}
	read := func(name, title, desc string, out reflect.Type, args []ArgSpec) Command {
		return Command{
			Name: "ember.request." + name, Title: "Ember: " + title, Category: emberCategory, Description: desc, Args: args, JSON: out,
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
					older, err := ember.MessagesAfter(h.Messages, a.String("after"))
					if err != nil {
						return Result{}, emberErr("after", err)
					}
					return withRead[pageapi.EmberMessagePage](ctx, r, c, "ember.request.messages", a, listRequestMessages(older, filter), nil)
				case "list":
					return withRead[pageapi.EmberRequestListResult](ctx, r, c, "ember.request.list", a, listRequests(h, filter), nil)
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
		return Result{Message: requestLine(req), JSON: publicrecord.EmberRequest(req)}, nil
	}
	return r.RegisterAll(
		emberRecall(r, d.Ember, search),
		read("messages", "Find User Messages", "Find delivered user messages in the resident chat by text and sent date, newest first. Includes item ids and any existing request.",
			reflect.TypeFor[pageapi.EmberMessagePage](), append(slices.Clone(search), afterArg("the item id of its last message"))),
		read("list", "Find Requests", "Find requests by original date and text in titles, messages, decisions, tasks, workers, branches or outcomes. Most recently touched first.",
			reflect.TypeFor[pageapi.EmberRequestListResult](), search),
		read("show", "Show Request", "Show the original message, follow-ups, decisions, tasks and subtasks with workers, reports and outcomes.",
			reflect.TypeFor[EmberRequestDetail](), []ArgSpec{id}),
		Command{
			Name: "ember.request.add", Title: "Ember: Add Request", Category: emberCategory, JSON: reflect.TypeFor[pageapi.EmberRequest](),
			Description: "Start a private request at one delivered user message. Its item id becomes the request id.",
			NoPalette:   true, NoKeybinding: true, NoIndex: true,
			Args: []ArgSpec{
				{Name: "id", Type: String, Required: true, Positional: true, Description: "Exact user item id from ember request messages"},
				{Name: "title", Type: String, Required: true, Positional: true, Description: "A short title, one line up to 200 bytes"},
			}, Run: write,
		},
		Command{
			Name: "ember.request.link", Title: "Ember: Link to Request", Category: emberCategory, JSON: reflect.TypeFor[pageapi.EmberRequest](),
			Description: "Attach an existing task group or a later delivered user message. A task group belongs to one request.",
			NoPalette:   true, NoKeybinding: true, NoIndex: true,
			Args: []ArgSpec{id,
				{Name: "task", Type: String, ID: EmberTaskID, Description: "Task id. A subtask links the whole parent group"},
				{Name: "item", Type: String, Description: "Exact follow-up item id from ember request messages"},
				{Name: "decision", Type: Bool, Description: "Mark the user message as a decision"},
			}, Run: write,
		},
	)
}

func requestFilter(a Args) (ember.Search, error) {
	f := ember.Search{Query: strings.TrimSpace(a.String("query")), From: a.String("from"), To: a.String("to"), Limit: a.Int("limit")}
	if a.Has("limit") && (f.Limit < 1 || f.Limit > 200) {
		return f, InvalidArg("limit", "limit is 1 to 200, not %d", f.Limit)
	}
	if field, err := f.Check(); err != nil {
		return f, InvalidArg(field, "%v", err)
	}
	return f, nil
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

func listRequestMessages(all []ember.RequestMessage, f ember.Search) Result {
	out, more := f.Messages(all)
	var lines []string
	for _, m := range out {
		lines = append(lines, messageLine(m, true))
	}
	if more {
		lines = append(lines, "More matches: narrow the search, or go on with --after "+out[len(out)-1].ItemID)
	}
	return Result{Message: cmp.Or(strings.Join(lines, "\n"), "no matching user messages")}
}

func requestLine(r ember.Request) string {
	return fmt.Sprintf("%s %s %s · updated %s · tasks %s", r.CreatedAt.Local().Format(time.DateOnly), r.ID, r.Title,
		r.UpdatedAt.Local().Format("2006-01-02 15:04"), cmp.Or(strings.Join(r.TaskIDs, ", "), "none"))
}

func listRequests(h ember.RequestHistory, f ember.Search) Result {
	found, more := f.Requests(h)
	var lines []string
	for _, r := range found {
		lines = append(lines, requestLine(r))
	}
	if more {
		lines = append(lines, "More matches: narrow the search")
	}
	return Result{Message: cmp.Or(strings.Join(lines, "\n"), "no matching requests")}
}

// EmberRequestDetail is ember.request.show's JSON.
type EmberRequestDetail struct {
	Request  pageapi.EmberRequest       `json:"request"`
	Messages []pageapi.EmberMessage     `json:"messages" doc:"The user's, the oldest first: the one it began with, the later ones and the decisions."`
	Tasks    []pageapi.EmberTaskSummary `json:"tasks" doc:"Its tasks with their pieces, in the board's order, closed ones too."`
}

func showRequest(h ember.RequestHistory, id string, now time.Time) (Result, error) {
	i := slices.IndexFunc(h.Board.Requests, func(r ember.Request) bool { return r.ID == id })
	if i < 0 {
		return Result{}, emberErr("id", fmt.Errorf("%w: no request %s", ember.ErrNotFound, id))
	}
	req := h.Board.Requests[i]
	v := EmberRequestDetail{Request: publicrecord.EmberRequest(req), Messages: []pageapi.EmberMessage{}, Tasks: []pageapi.EmberTaskSummary{}}
	lines := []string{requestLine(req)}
	for _, m := range h.Messages {
		if m.RequestID == id {
			v.Messages = append(v.Messages, publicrecord.EmberMessage(m))
			lines = append(lines, messageLine(m, false))
		}
	}
	for _, t := range h.Board.Tasks {
		if slices.Contains(req.TaskIDs, cmp.Or(t.ParentID, t.ID)) {
			v.Tasks = append(v.Tasks, publicrecord.EmberTask(t, h.Board.Tasks))
			lines = append(lines, formatEmberTask(t, h.Board.Tasks, now))
		}
	}
	return Result{Message: strings.Join(lines, "\n\n"), JSON: v}, nil
}
