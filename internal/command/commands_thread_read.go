package command

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"reflect"
	"slices"
	"strings"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/publicrecord"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// thread.read: a conversation as an agent reads it, a log that says what happened with a
// page of its latest items. The daemon pages (ListThreadItemsRequest.query), so a long
// conversation is not sent whole. The read of the same name gives a page the items to draw.

func threadRead(b ThreadBackend) Command {
	return Command{
		Name:      "thread.read",
		JSON:      reflect.TypeFor[pageapi.TranscriptPage](),
		NoPalette: true,
		ReadOnly:  true,
		Title:     "Read Thread",
		Description: "Print a thread's latest items as a readable log, or those before or after an item, or one item whole. " +
			"--json: the page that the read of the same name gives, {items, before, after, mark, etag}.",
		Category:     "Thread",
		NoKeybinding: true,
		Args: []ArgSpec{
			positional(threadArg()),
			{Name: "limit", Type: Int, Default: "20", Description: "How many: the last, or after one the first (0: all)"},
			{Name: "before", Type: String, Description: "Only items before this one: its id, ordinal (#N in the log) or before of a previous read"},
			{Name: "after", Type: String, Description: "Only items after this one, given alike (after or mark of a previous read)"},
			{Name: "item", Type: String, Description: "Only this item, whole: its id or ordinal (#N in the log)"},
			{Name: "agent", Type: String, Description: "Only what this subagent did: its id in thread agents"},
			// A list of values is a repeated string (ArgSpec.validate): Run checks each.
			{Name: "kinds", Type: String, Repeatable: true,
				Description: "Only items of these kinds, comma-separated or the flag again: " + strings.Join(pageapi.TranscriptItemKind("").Values(), ", ") +
					". assistant-text is Claude's text; tool-call, permission and question what it asked for"},
			{Name: "full", Type: Bool, Description: "Whole texts, tool inputs and outputs, not one line each"},
		},
		When: hasThread,
		Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
			if a.Int("limit") < 0 {
				return Result{}, InvalidArg("limit", "limit must be 0 (all) or more, not %d", a.Int("limit"))
			}
			id, since, before, item := a.String("thread"), a.String("after"), a.String("before"), a.String("item")
			if since != "" && before != "" {
				return Result{}, InvalidArg("before", "give before or after, not both")
			}
			if item != "" && (since != "" || before != "") {
				return Result{}, InvalidArg("item", "item is one item: give it without before or after")
			}
			kinds := splitList(a.String("kinds"))
			for _, k := range kinds {
				if !slices.Contains(pageapi.TranscriptItemKind("").Values(), k) {
					return Result{}, InvalidArg("kinds", "%q is no kind of item: one of %s", k, strings.Join(pageapi.TranscriptItemKind("").Values(), ", "))
				}
			}
			res, err := b.ListItems(ctx, connect.NewRequest(&v1.ListThreadItemsRequest{ThreadId: id, Query: &v1.ThreadItemsQuery{
				Last: int32(a.Int("limit")), Since: since, Before: before, Item: item, Agent: a.String("agent"), Kinds: kinds,
			}}))
			if gone, ok := removedFrom(err); ok {
				return Result{}, removedError(gone, "") // like thread.list of one thread and thread.wait
			}
			if err != nil {
				return Result{}, err
			}
			p := res.Msg.GetPage()
			full := a.Bool("full") || item != "" // one item is whole
			msg := FormatThreadItems(&v1.ThreadItemsSnapshot{ThreadId: id, Items: p.GetItems()}, full)
			page := pageapi.TranscriptPage{Items: []pageapi.TranscriptItem{}, Before: p.GetBefore(), Mark: p.GetNextSince()}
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
				page.Items = append(page.Items, publicrecord.Item(it, full))
			}
			page.ETag = pageETag(page)
			return Result{Message: msg, JSON: page}, nil
		},
	}
}

// pageETag is what changes whenever the page does, as the read's etag: the first 8 bytes of the
// sha256 of the page without it, in hex. Compare it only with one of an earlier thread read.
func pageETag(page pageapi.TranscriptPage) string {
	page.ETag = ""
	b, _ := json.Marshal(page) // plain values
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:8])
}
