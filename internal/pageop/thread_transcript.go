package pageop

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/publicrecord"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider {
		return plugin.WatchedJSON(pageapi.ThreadTranscript, threadTranscript{d})
	})
}

// The sizes of a page of a conversation. Everything else in an item is short, but for what
// the tools were given and returned, which can be whole files.
const (
	maxItemText       = publicrecord.MaxItemText
	maxToolText       = publicrecord.MaxToolText
	maxTranscriptPage = 1 << 20 // of JSON
)

// itemKind is the kind of a stored item as a page has it, "" for one that a later version of the
// app stored.
func itemKind(it thread.Item) pageapi.TranscriptItemKind {
	if it.Kind == thread.KindHTML {
		if it.HTML != nil && it.HTML.Markup != "" {
			return pageapi.ItemVisual
		}
		return pageapi.ItemArtifact
	}
	return itemKinds[it.Kind]
}

var itemKinds = map[thread.ItemKind]pageapi.TranscriptItemKind{
	thread.KindUserMessage: pageapi.ItemUserMessage, thread.KindAssistantText: pageapi.ItemAssistantText, thread.KindThinking: pageapi.ItemThinking,
	thread.KindToolCall: pageapi.ItemToolCall, thread.KindPermission: pageapi.ItemPermission, thread.KindQuestion: pageapi.ItemQuestion,
	thread.KindTurnEnd: pageapi.ItemTurnEnd, thread.KindError: pageapi.ItemError, thread.KindCompaction: pageapi.ItemCompaction,
	thread.KindCommandOutput: pageapi.ItemCommandOutput, thread.KindNote: pageapi.ItemNote, thread.KindTheme: pageapi.ItemTheme,
}

// threadTranscript is a page of a thread's log. Unlike a window of the app that shows the
// thread it is no viewer, so nothing counts as seen because a page reads it.
type threadTranscript struct{ Deps }

func (threadTranscript) Normalize(a *pageapi.TranscriptArgs) error {
	if err := needID(&a.ID); err != nil {
		return err
	}
	if a.Before != "" && a.After != "" {
		return errors.New("give before or after, not both")
	}
	slices.Sort(a.Kinds)
	a.Kinds = slices.Compact(a.Kinds)
	for _, k := range a.Kinds {
		if all := k.Values(); !slices.Contains(all, string(k)) {
			return fmt.Errorf("kinds has %q, not one of %s", k, strings.Join(all, ", "))
		}
	}
	return limited(&a.Limit, 50, 200)
}

// Read writes the page from its items' JSON, whose size decides how many there are.
func (p threadTranscript) Read(ctx context.Context, a pageapi.TranscriptArgs) (json.RawMessage, error) {
	q := thread.TranscriptQuery{Limit: int(*a.Limit), Before: a.Before, After: a.After}
	if a.Agent != "" {
		// The store knows a subagent's items by the call that started it.
		t, err := p.Threads.thread(a.ID)
		if err != nil {
			return nil, err
		}
		i := slices.IndexFunc(t.AgentRuns, func(r thread.AgentRun) bool { return r.ID == a.Agent })
		if i < 0 {
			return nil, pageapi.Errorf(pageapi.NotFound, "the thread has no subagent with the id %q", a.Agent)
		}
		if q.Agent = t.AgentRuns[i].ToolUseID; q.Agent == "" {
			return emptyTranscript(), nil // its call is not known, and so none of its items
		}
	}
	q.Want = func(it thread.Item) bool {
		k := itemKind(it)
		return k != "" && (len(a.Kinds) == 0 || slices.Contains(a.Kinds, k))
	}
	page, err := p.Threads.Transcript(ctx, a.ID, q)
	if errors.Is(err, thread.ErrItemGone) {
		return nil, pageapi.Errorf(pageapi.Changed, "the item is no longer in the conversation: read its last page again")
	}
	if err != nil {
		return nil, storeError(err)
	}
	// The items next to where the page is asked for come first: the last ones, or after an
	// item the first ones.
	fromStart := a.After != ""
	items := make([]json.RawMessage, 0, len(page.Items))
	first, last := "", "" // the ids of the items that the page has
	size := 0
	for i := range page.Items {
		if !fromStart {
			i = len(page.Items) - 1 - i
		}
		raw, err := plugin.EncodeResult(transcriptItem(p.Threads.messages.Item(page.Items[i]), false), "item")
		if err != nil {
			return nil, err
		}
		if size += len(raw) + 1; size > maxTranscriptPage && len(items) > 0 {
			if fromStart {
				page.Later = true
			} else {
				page.Earlier = true
			}
			break
		}
		items = append(items, raw)
		if fromStart || last == "" {
			last = page.Items[i].ID
		}
		if !fromStart || first == "" {
			first = page.Items[i].ID
		}
	}
	if !fromStart {
		slices.Reverse(items)
	}
	out := bytes.NewBufferString(`{"items":[`)
	for i, raw := range items {
		if i > 0 {
			out.WriteByte(',')
		}
		out.Write(raw)
	}
	out.WriteByte(']')
	// A cursor is an item's id: that of the first one, or of the last one.
	for _, c := range []struct {
		name, id string
		more     bool
	}{{"before", first, page.Earlier}, {"after", last, page.Later}} {
		if c.more && c.id != "" {
			id, _ := json.Marshal(c.id) // a string
			fmt.Fprintf(out, `,"%s":%s`, c.name, id)
		}
	}
	return withETag(out), nil
}

// withETag ends a page whose fields are written into out with its etag: what changes whenever
// they do.
func withETag(out *bytes.Buffer) json.RawMessage {
	sum := sha256.Sum256(out.Bytes())
	fmt.Fprintf(out, `,"etag":"%s"}`, hex.EncodeToString(sum[:8]))
	return out.Bytes()
}

// emptyTranscript is a page without items.
func emptyTranscript() json.RawMessage {
	return withETag(bytes.NewBufferString(`{"items":[]`))
}

func (p threadTranscript) Changes(a pageapi.TranscriptArgs) []plugin.Change {
	return []plugin.Change{calm(p.onThreadLog(a.ID, thread.ItemAppended{}, thread.ItemUpdated{}, thread.ItemDelta{}, thread.ItemsReset{}),
		plugin.On(p.Bus, func(e thread.Event) bool { return e == thread.Event(thread.Removed{ID: a.ID}) }),
	)}
}
