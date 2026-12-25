package thread

import (
	"errors"
	"slices"
	"testing"
)

func TestPageOf(t *testing.T) {
	t.Parallel()
	items := []Item{
		{ID: "1", Kind: KindUserMessage},
		{ID: "2", Kind: KindAssistantText},
		{ID: "sub-1", Kind: KindAssistantText, ParentToolUseID: "agent"},
		{ID: "3", Kind: KindToolCall},
		{ID: "sub-2", Kind: KindToolCall, ParentToolUseID: "agent"},
		{ID: "4", Kind: KindAssistantText},
	}
	kinds := func(want ...ItemKind) func(Item) bool {
		return func(it Item) bool { return slices.Contains(want, it.Kind) }
	}
	for _, tt := range []struct {
		name           string
		q              TranscriptQuery
		want           []string
		earlier, later bool
	}{
		{"all of them", TranscriptQuery{}, []string{"1", "2", "3", "4"}, false, false},
		{"the last ones", TranscriptQuery{Limit: 2}, []string{"3", "4"}, true, false},
		{"as many as there are", TranscriptQuery{Limit: 4}, []string{"1", "2", "3", "4"}, false, false},
		{"before one", TranscriptQuery{Limit: 2, Before: "4"}, []string{"2", "3"}, true, true},
		{"before one, to the start", TranscriptQuery{Limit: 2, Before: "3"}, []string{"1", "2"}, false, true},
		{"before the first", TranscriptQuery{Limit: 2, Before: "1"}, nil, false, true},
		{"after one", TranscriptQuery{Limit: 2, After: "1"}, []string{"2", "3"}, true, true},
		{"after one, to the end", TranscriptQuery{Limit: 2, After: "2"}, []string{"3", "4"}, true, false},
		{"after the last", TranscriptQuery{Limit: 2, After: "4"}, nil, true, false},
		{"a subagent's", TranscriptQuery{Agent: "agent"}, []string{"sub-1", "sub-2"}, false, false},
		{"of a kind", TranscriptQuery{Limit: 1, Want: kinds(KindAssistantText)}, []string{"4"}, true, false},
		{"of two kinds", TranscriptQuery{Want: kinds(KindUserMessage, KindToolCall)}, []string{"1", "3"}, false, false},
		// A cursor is any item's id, of a kind the page leaves out too: thread.read says so.
		{"of a kind before an item of another", TranscriptQuery{Before: "4", Want: kinds(KindUserMessage)}, []string{"1"}, false, true},
		{"before a subagent's item", TranscriptQuery{Before: "sub-2"}, []string{"1", "2", "3"}, false, true},
	} {
		t.Run(tt.name, func(t *testing.T) {
			p, err := PageOf(items, tt.q)
			if err != nil {
				t.Fatal(err)
			}
			var got []string
			for _, it := range p.Items {
				got = append(got, it.ID)
			}
			if !slices.Equal(got, tt.want) || p.Earlier != tt.earlier || p.Later != tt.later {
				t.Errorf("got %v, earlier %t, later %t", got, p.Earlier, p.Later)
			}
		})
	}
	for _, q := range []TranscriptQuery{{Before: "gone"}, {After: "gone"}} {
		if _, err := PageOf(items, q); !errors.Is(err, ErrItemGone) {
			t.Errorf("before %q, after %q: %v", q.Before, q.After, err)
		}
	}
}

// What a page reads of a conversation is no view of it, and what nobody has to answer is not
// among the requests.
func TestTranscriptOfAThread(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	s := e.create(CreateOptions{ProjectID: "r1"})
	if _, err := e.m.Transcript(e.ctx(), s.ID, TranscriptQuery{Limit: 10}); err != nil {
		t.Error(err)
	}
	if _, err := e.m.Item(e.ctx(), s.ID, "gone"); !errors.Is(err, ErrItemGone) {
		t.Errorf("an item that is not there: %v", err)
	}
	if got, err := e.m.PendingItems(e.ctx(), s.ID); err != nil || len(got) != 0 {
		t.Errorf("requests: %v %v", got, err)
	}
	for _, err := range []error{
		func() error { _, err := e.m.Transcript(e.ctx(), "s-gone", TranscriptQuery{}); return err }(),
		func() error { _, err := e.m.Item(e.ctx(), "s-gone", "a"); return err }(),
		func() error { _, err := e.m.PendingItems(e.ctx(), "s-gone"); return err }(),
	} {
		if !errors.Is(err, ErrNotFound) {
			t.Errorf("a thread that is not there: %v", err)
		}
	}
	pending := Item{ID: "a", Request: &Request{State: RequestPending}}
	if got := PendingOf([]Item{{ID: "text"}, pending, {ID: "b", Request: &Request{State: RequestAllowed}}}); len(got) != 1 || got[0].ID != "a" {
		t.Errorf("PendingOf = %v", got)
	}
}
