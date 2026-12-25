package api

import (
	"cmp"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/publicrecord"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

// Pages of a thread's items for agents (ListThreadItemsRequest.query, thread.read): the
// last few items of a role, or the ones after an item, and where to read on.

// itemPage is a query's answer before mapping.
type itemPage struct {
	items     []thread.Item
	nextSince string
	more      bool
	before    string
}

// pageItems selects q's page of items: those of q's role and kinds, and with agentCall those
// of the subagent that this Agent call started; after q.since (an item id, else an ordinal)
// the first q.last of them by ordinal, else the last q.last, with q.before of those before it;
// q.last 0 is every one. The page is in the log's order: by ordinal, except a message Claude
// read later than it arrived sits where it read it; counting by ordinal keeps since from
// skipping it. A since that names no item of the thread and is no number is NotFound. With
// q.item the page is that one item.
func pageItems(items []thread.Item, q *v1.ThreadItemsQuery, agentCall string) (itemPage, error) {
	if q.GetSince() != "" && q.GetBefore() != "" {
		return itemPage{}, connect.NewError(connect.CodeInvalidArgument, errors.New("give before or after, not both"))
	}
	if q.GetItem() != "" {
		return oneItem(items, q)
	}
	since, hasSince, err := itemOrdinal(items, q.GetSince())
	if err != nil {
		return itemPage{}, err
	}
	before, hasBefore, err := itemOrdinal(items, q.GetBefore())
	if err != nil {
		return itemPage{}, err
	}
	var sel []thread.Item
	p := itemPage{}
	earlier := false
	for _, it := range items {
		switch {
		case !roleMatches(q.GetRole(), it), len(q.GetKinds()) > 0 && !slices.Contains(q.GetKinds(), string(publicrecord.ItemKind(it))),
			agentCall != "" && it.ParentToolUseID != agentCall:
		case hasSince && it.Ordinal <= since:
			earlier = true
		case hasBefore && it.Ordinal >= before:
			p.more = true
		default:
			sel = append(sel, it)
		}
	}
	p.items = sel
	if n := int(q.GetLast()); n > 0 && len(sel) > n {
		byOrd := slices.SortedFunc(slices.Values(sel), func(a, b thread.Item) int { return cmp.Compare(a.Ordinal, b.Ordinal) })
		keep := byOrd[len(byOrd)-n:]
		if hasSince {
			keep, p.more = byOrd[:n], true
		} else {
			earlier = true
		}
		lo, hi := keep[0].Ordinal, keep[len(keep)-1].Ordinal
		p.items = slices.DeleteFunc(slices.Clone(sel), func(it thread.Item) bool { return it.Ordinal < lo || it.Ordinal > hi })
	}
	p.nextSince = thread.NextSince(p.items, q.GetSince())
	if earlier && len(p.items) > 0 {
		p.before = slices.MinFunc(p.items, func(a, b thread.Item) int { return cmp.Compare(a.Ordinal, b.Ordinal) }).ID
	}
	return p, nil
}

// oneItem is the page of q.item alone: the item with that id, else that ordinal.
func oneItem(items []thread.Item, q *v1.ThreadItemsQuery) (itemPage, error) {
	if q.GetSince() != "" || q.GetBefore() != "" {
		return itemPage{}, connect.NewError(connect.CodeInvalidArgument, errors.New("item is one item: give it without before or after"))
	}
	ord, _, err := itemOrdinal(items, q.GetItem())
	if err != nil {
		return itemPage{}, err
	}
	for _, it := range items {
		if it.Ordinal == ord {
			return itemPage{items: []thread.Item{it}, nextSince: it.ID}, nil
		}
	}
	return itemPage{}, connect.NewError(connect.CodeNotFound, fmt.Errorf("the thread has no item %s", q.GetItem()))
}

// itemOrdinal reads a since or a before: the ordinal of the item with that id, else the number
// itself ("5" or "#5"). ok is false for "".
func itemOrdinal(items []thread.Item, since string) (ord int64, ok bool, err error) {
	if since == "" {
		return 0, false, nil
	}
	for _, it := range items {
		if it.ID == since {
			return it.Ordinal, true, nil
		}
	}
	// "#5" is how thread read prints an ordinal.
	if n, err := strconv.ParseInt(strings.TrimPrefix(since, "#"), 10, 64); err == nil && n >= 0 {
		return n, true, nil
	}
	return 0, false, connect.NewError(connect.CodeNotFound, fmt.Errorf("the thread has no item %s (give an item id or an ordinal)", since))
}

// roleMatches: it is of the role (any for UNSPECIFIED).
func roleMatches(role v1.ThreadItemRole, it thread.Item) bool {
	switch role {
	case v1.ThreadItemRole_THREAD_ITEM_ROLE_USER:
		return it.Kind == thread.KindUserMessage && it.Origin != thread.OriginWake
	case v1.ThreadItemRole_THREAD_ITEM_ROLE_WAKE:
		return it.Kind == thread.KindUserMessage && it.Origin == thread.OriginWake
	case v1.ThreadItemRole_THREAD_ITEM_ROLE_ASSISTANT:
		return it.Kind == thread.KindAssistantText
	case v1.ThreadItemRole_THREAD_ITEM_ROLE_TOOL:
		return it.Kind == thread.KindToolCall || it.Kind == thread.KindPermission || it.Kind == thread.KindQuestion
	case v1.ThreadItemRole_THREAD_ITEM_ROLE_NOTE:
		return it.Kind == thread.KindNote
	default:
		return true
	}
}

// pageToProto maps a page.
func pageToProto(id string, p itemPage) *v1.ThreadItemsPage {
	out := &v1.ThreadItemsPage{ThreadId: id, NextSince: p.nextSince, More: p.more, Before: p.before, Items: make([]*v1.ThreadItem, len(p.items))}
	for i, it := range p.items {
		out.Items[i] = itemToProto(it)
	}
	return out
}
