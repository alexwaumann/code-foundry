package command

import (
	"context"
	"fmt"
	"reflect"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/publicrecord"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// thread.read (docs/notes/agents-5-cli.md): a lighter thread.items for an agent reading
// another thread. The daemon pages (ListThreadItemsRequest.query), so a long
// conversation is not sent whole. A separate command rather than thread.items with more
// args: its defaults differ (the last 20 items, not all) and so does its JSON (a page
// with before and after).

// ThreadReadPage is thread.read's --json: the items it printed, and where to read on. Like
// thread.transcript it is read both ways.
type ThreadReadPage struct {
	Items  []pageapi.TranscriptItem `json:"items"`
	Before string                   `json:"before,omitempty" doc:"More items match before these: give it as before to read them. Left out when there are none, and on a page without items."`
	After  string                   `json:"after,omitempty" doc:"More items match after these: give it as after to read them. Left out when there are none, and on a page without items."`
	Mark   string                   `json:"mark,omitempty" doc:"Where these end: give it as after later, for what the thread said since. A text that was still being written comes again then, whole. Left out when there is nothing to read after."`
}

// ThreadItemRoles are thread.read's role values.
var ThreadItemRoles = []string{"user", "assistant", "tool", "note", "wake"}

var threadItemRoles = map[string]v1.ThreadItemRole{
	"user":      v1.ThreadItemRole_THREAD_ITEM_ROLE_USER,
	"assistant": v1.ThreadItemRole_THREAD_ITEM_ROLE_ASSISTANT,
	"tool":      v1.ThreadItemRole_THREAD_ITEM_ROLE_TOOL,
	"note":      v1.ThreadItemRole_THREAD_ITEM_ROLE_NOTE,
	"wake":      v1.ThreadItemRole_THREAD_ITEM_ROLE_WAKE,
}

func threadRead(b ThreadBackend, idArg ArgSpec) Command {
	idArg.Positional = true
	return Command{
		Name:      "thread.read",
		JSON:      reflect.TypeFor[ThreadReadPage](),
		NoPalette: true,
		ReadOnly:  true,
		Title:     "Read Thread",
		Description: "Print a thread's latest items as a log, like thread.items, or those before or after an item. " +
			"--json: {items, before, after, mark}.",
		Category:     "Thread",
		NoKeybinding: true,
		Args: []ArgSpec{
			idArg,
			{Name: "limit", Type: Int, Default: "20", Description: "How many: the last, or after one the first (0: all)"},
			{Name: "before", Type: String, Description: "Only items before this one: its id, ordinal (#N in the log) or before of a previous read"},
			{Name: "after", Type: String, Description: "Only items after this one, given alike (after or mark of a previous read)"},
			{Name: "role", Type: Enum, Enum: ThreadItemRoles, Description: "Only of this role: assistant is Claude's text; tool is calls, permission requests, questions"},
			{Name: "full", Type: Bool, Description: "Whole texts, tool inputs and outputs, not one line each"},
		},
		When: hasThread,
		Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
			if a.Int("limit") < 0 {
				return Result{}, InvalidArg("limit", "limit must be 0 (all) or more, not %d", a.Int("limit"))
			}
			id, since, before := a.String("id"), a.String("after"), a.String("before")
			if since != "" && before != "" {
				return Result{}, InvalidArg("before", "give before or after, not both")
			}
			res, err := b.ListItems(ctx, connect.NewRequest(&v1.ListThreadItemsRequest{ThreadId: id, Query: &v1.ThreadItemsQuery{
				Last: int32(a.Int("limit")), Since: since, Before: before, Role: threadItemRoles[a.String("role")],
			}}))
			if gone, ok := removedFrom(err); ok {
				return Result{}, removedError(gone, "") // like thread.get and thread.wait
			}
			if err != nil {
				return Result{}, err
			}
			p := res.Msg.GetPage()
			msg := FormatThreadItems(&v1.ThreadItemsSnapshot{ThreadId: id, Items: p.GetItems()}, a.Bool("full"))
			page := ThreadReadPage{Items: []pageapi.TranscriptItem{}, Before: p.GetBefore(), Mark: p.GetNextSince()}
			if n := len(p.GetItems()); n > 0 && p.GetMore() {
				// The mark can be since itself, when all of these are still being written.
				if page.After = page.Mark; page.After == since {
					page.After = p.GetItems()[n-1].GetId()
				}
			}
			switch {
			case len(p.GetItems()) == 0 && since != "":
				msg = "(nothing after " + since + " yet)"
			case len(p.GetItems()) == 0 && before != "":
				msg = "(nothing before " + before + ")"
			}
			if page.Before != "" && since == "" {
				msg = fmt.Sprintf("(earlier: --before %s)\n", page.Before) + msg
			}
			if page.After != "" && before == "" {
				msg += fmt.Sprintf("\n(more: --after %s reads on)", page.After)
			}
			for _, it := range p.GetItems() {
				page.Items = append(page.Items, publicrecord.Item(it, a.Bool("full")))
			}
			return Result{Message: msg, JSON: page}, nil
		},
	}
}
