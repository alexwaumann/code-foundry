package thread

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"slices"
)

// Pages of a conversation, for readers that want a few of its items and not all
// (the resource thread.read). Store.Items copies every one.

// TranscriptQuery selects items of a thread's log, in its order.
type TranscriptQuery struct {
	// Agent is the Agent tool_use of the subagent run whose items these are; "" for the
	// thread's own.
	Agent string
	// Want says whether an item is wanted; nil for every one.
	Want func(Item) bool
	// Limit is the most items: the last ones, or with After the first ones. 0 for no limit.
	Limit int
	// Before and After are item ids: only what is before, or after, that item. One of them at
	// most.
	Before, After string
}

// TranscriptPage is what a TranscriptQuery selects.
type TranscriptPage struct {
	Items []Item
	// Earlier and Later: there are more such items before the first one, or after the last.
	Earlier, Later bool
}

// NextSince is where the next read goes on after items: the item with the highest ordinal
// before the first one still streaming (in ordinal order: a placed message sits after items
// with higher ordinals), else since. A text still being written then comes again, whole.
func NextSince(items []Item, since string) string {
	byOrd := slices.SortedFunc(slices.Values(items), func(a, b Item) int { return cmp.Compare(a.Ordinal, b.Ordinal) })
	for _, it := range byOrd {
		if it.Streaming {
			break
		}
		since = it.ID
	}
	return since
}

// ErrItemGone: a TranscriptQuery names an item that the thread does not have, or has no more.
var ErrItemGone = errors.New("thread: no such item")

func (q TranscriptQuery) matches(it Item) bool {
	return it.ParentToolUseID == q.Agent && (q.Want == nil || q.Want(it))
}

// PageOf is q's page of items. The items are not copied deep: what they point to is never
// changed, as in an ItemsSnapshot.
func PageOf(items []Item, q TranscriptQuery) (TranscriptPage, error) {
	from, to := 0, len(items)
	for _, cursor := range []string{q.Before, q.After} {
		if cursor == "" {
			continue
		}
		at := len(items) - 1
		for at >= 0 && items[at].ID != cursor { // most are near the end
			at--
		}
		if at < 0 {
			return TranscriptPage{}, fmt.Errorf("%w: %s", ErrItemGone, cursor)
		}
		if cursor == q.Before {
			to = at
		} else {
			from = at + 1
		}
	}
	limit := q.Limit
	if limit <= 0 {
		limit = len(items)
	}
	var p TranscriptPage
	if q.After != "" {
		p.Earlier = true // the cursor itself
		for _, it := range items[from:to] {
			if !q.matches(it) {
				continue
			}
			if len(p.Items) == limit {
				p.Later = true
				break
			}
			p.Items = append(p.Items, it)
		}
		return p, nil
	}
	p.Later = q.Before != ""
	for _, it := range slices.Backward(items[from:to]) {
		if !q.matches(it) {
			continue
		}
		if len(p.Items) == limit {
			p.Earlier = true
			break
		}
		p.Items = append(p.Items, it)
	}
	slices.Reverse(p.Items)
	return p, nil
}

// Transcript is a page of thread id's conversation. Unlike WatchItems it is no view of the
// thread: nothing counts as seen.
func (m *Manager) Transcript(ctx context.Context, id string, q TranscriptQuery) (TranscriptPage, error) {
	t, err := m.thread(ctx, id)
	if err != nil {
		return TranscriptPage{}, err
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	return PageOf(t.items, q)
}

// Item is one item of thread id's conversation.
func (m *Manager) Item(ctx context.Context, id, itemID string) (Item, error) {
	t, err := m.thread(ctx, id)
	if err != nil {
		return Item{}, err
	}
	it, ok := t.get(itemID)
	if !ok {
		return Item{}, fmt.Errorf("%w: %s", ErrItemGone, itemID)
	}
	return it, nil
}

// PendingItems are the permission requests and questions of thread id that wait on the user,
// as Pending lists them, whole.
func (m *Manager) PendingItems(ctx context.Context, id string) ([]Item, error) {
	t, err := m.thread(ctx, id)
	if err != nil {
		return nil, err
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	return PendingOf(t.items), nil
}

// PendingOf are the items that wait on the user.
func PendingOf(items []Item) []Item {
	var out []Item
	for i := range items { // an item is large, and there can be thousands
		if r := items[i].Request; r != nil && r.State == RequestPending {
			out = append(out, items[i])
		}
	}
	return out
}

// MayAsk reports that the thread can have pending requests: its process runs, or it passed
// on another thread's question or shows a request of the app's own, which outlive the process.
// Nobody needs to load the conversation of any other.
func (t Thread) MayAsk() bool { return t.State != StateDisconnected || t.PassedUp > 0 || t.AppAsks > 0 }

// Summary is a permission request or a question in one line, as in PendingRequest.
func (it Item) Summary() string {
	if it.Request == nil {
		return ""
	}
	return requestSummary(it)
}
