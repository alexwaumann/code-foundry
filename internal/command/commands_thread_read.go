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
// with next, not the snapshot with pending requests and agents).

// ThreadReadPage is thread.read's --json: the items it printed, and where to read on.
type ThreadReadPage struct {
	Items []pageapi.TranscriptItem `json:"items"`
	More  bool                     `json:"more" doc:"More items match after these (only with after and last): give next as after to read them."`
	Next  string                   `json:"next,omitempty" doc:"Give it as after to read on: the id of the last item, or of the last one before a text still streaming (which the next read gives again, whole by then). Left out when there is nothing to read after."`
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
		Description: "Print a thread's latest items as a readable log, like thread.items: the last 20, or with after the ones " +
			"after an item (oldest first, at most last). --json: {items, more, next}.",
		Category:     "Thread",
		NoKeybinding: true,
		Args: []ArgSpec{
			idArg,
			{Name: "last", Type: Int, Default: "20", Description: "How many items: the last ones, or with after the first ones after it (0: all)"},
			{Name: "after", Type: String, Description: "Only items after this one: an item id (next of a previous read) or its ordinal (#N in the log)"},
			{Name: "role", Type: Enum, Enum: ThreadItemRoles, Description: "Only items of this role: user, assistant (Claude's text), tool (calls, permission requests, questions), note, or wake"},
			{Name: "full", Type: Bool, Description: "Print whole texts, tool inputs and outputs instead of one line each"},
		},
		When: hasThread,
		Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
			if a.Int("last") < 0 {
				return Result{}, InvalidArg("last", "last must be 0 (all) or more, not %d", a.Int("last"))
			}
			id, since := a.String("id"), a.String("after")
			res, err := b.ListItems(ctx, connect.NewRequest(&v1.ListThreadItemsRequest{ThreadId: id, Query: &v1.ThreadItemsQuery{
				Last: int32(a.Int("last")), Since: since, Role: threadItemRoles[a.String("role")],
			}}))
			if gone, ok := removedFrom(err); ok {
				return Result{}, removedError(gone, "") // like thread.get and thread.wait
			}
			if err != nil {
				return Result{}, err
			}
			p := res.Msg.GetPage()
			msg := FormatThreadItems(&v1.ThreadItemsSnapshot{ThreadId: id, Items: p.GetItems()}, a.Bool("full"))
			switch {
			case len(p.GetItems()) == 0 && since != "":
				msg = "(nothing after " + since + " yet)"
			case p.GetMore():
				msg += fmt.Sprintf("\n(more: --after %s reads on)", p.GetNextSince())
			}
			page := ThreadReadPage{Items: []pageapi.TranscriptItem{}, More: p.GetMore(), Next: p.GetNextSince()}
			for _, it := range p.GetItems() {
				page.Items = append(page.Items, publicrecord.Item(it, a.Bool("full")))
			}
			return Result{Message: msg, JSON: page}, nil
		},
	}
}
