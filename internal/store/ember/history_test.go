package ember

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

func TestVisibleTurnHistory(t *testing.T) {
	t.Parallel()
	at := func(i int) time.Time { return today.Add(time.Duration(i) * time.Minute) }
	user := func(s string) thread.Item { return thread.Item{Kind: thread.KindUserMessage, Text: s} }
	text := func(s string) thread.Item { return thread.Item{Kind: thread.KindAssistantText, Text: s} }
	wake := thread.Item{Kind: thread.KindUserMessage, Origin: thread.OriginWake, Text: "worker wake"}
	tool := thread.Item{Kind: thread.KindToolCall}
	thinking := thread.Item{Kind: thread.KindThinking, Text: "thinking"}
	note := thread.Item{Kind: thread.KindNote, Text: "internal note"}
	end := thread.Item{Kind: thread.KindTurnEnd}
	quiet := text(thread.NothingNew)
	for _, tc := range []struct {
		name  string
		items []thread.Item
		since time.Time
		want  []Message
	}{
		{
			name:  "only trailing texts through thinking and notes, even with repeated words",
			items: []thread.Item{user("check"), text("same"), tool, text("same"), thinking, text("same"), note, text("done"), note, end},
			want:  []Message{{at(0), true, "check"}, {at(3), false, "same\n\nsame\n\ndone"}},
		},
		{
			name: "steers stay in the turn and only the user's own words count",
			items: []thread.Item{user("start"), text("draft"), tool, user("change it"), text("working"), wake,
				{Kind: thread.KindUserMessage, SentBy: "s-worker", Text: "report"}, text("changed"), end},
			want: []Message{{at(0), true, "start"}, {at(3), true, "change it"}, {at(7), false, "changed"}},
		},
		{
			name: "the last text stays above a late steer or an interruption",
			items: []thread.Item{user("go"), text("first"), text("last"), user("wait"), end,
				text("trying"), text("stopped"), tool, {Kind: thread.KindTurnEnd, Turn: &thread.TurnEnd{Interrupted: true}}},
			want: []Message{{at(0), true, "go"}, {at(2), false, "last"}, {at(3), true, "wait"}, {at(6), false, "stopped"}},
		},
		{
			name: "nested work cannot split the reply and an API error cannot be one",
			items: []thread.Item{text("a"), {Kind: thread.KindAssistantText, ParentToolUseID: "sub", Text: "nested"},
				{Kind: thread.KindTurnEnd, ParentToolUseID: "sub"}, text("b"), end, text("before"), text("last"),
				{Kind: thread.KindAssistantText, APIError: true, Text: "API failed"}, end},
			want: []Message{{at(0), false, "a\n\nb"}, {at(6), false, "last"}},
		},
		{
			name: "a failed open turn ends before the next wake",
			items: []thread.Item{user("go"), text("looking"), tool, text("stuck"), {Kind: thread.KindError, Text: "exit"},
				note, wake, tool, quiet, end, note, wake, quiet, end},
			want: []Message{{at(0), true, "go"}, {at(1), false, "looking\n\nstuck"}},
		},
		{
			name: "a permission on a tool and the question's tool have no rows of their own",
			items: []thread.Item{{Kind: thread.KindToolCall, Tool: &thread.ToolCall{Name: "Read", ToolUseID: "t"}},
				text("one"), {Kind: thread.KindPermission, Request: &thread.Request{ToolUseID: "t"}}, text("two"),
				{Kind: thread.KindToolCall, Tool: &thread.ToolCall{Name: "AskUserQuestion"}}, text("three"), end},
			want: []Message{{at(1), false, "one\n\ntwo\n\nthree"}},
		},
		{
			name: "wake before cutoff still hides its marker without promoting commentary",
			items: []thread.Item{wake, text("private"), tool, text(" `[Nothing NEW].` "), end,
				wake, wake, text("worker finished"), quiet, end},
			since: at(0),
			want:  []Message{{at(7), false, "worker finished"}},
		},
		{
			name: "only wake openings suppress a whole marker",
			items: []thread.Item{user("quote"), tool, wake, quiet, end, wake, user("repeat"), quiet, end,
				wake, text("[nothing new] is the marker"), end, wake, tool, user("stop"), quiet, end},
			want: []Message{{at(0), true, "quote"}, {at(3), false, thread.NothingNew}, {at(6), true, "repeat"},
				{at(7), false, thread.NothingNew}, {at(10), false, "[nothing new] is the marker"}, {at(14), true, "stop"}},
		},
		{
			name:  "exclusive cutoff inside the answer timestamps its first retained block",
			items: []thread.Item{user("earlier"), tool, text("earlier"), thinking, text("new"), end, text("new"), end},
			since: at(2),
			want:  []Message{{at(4), false, "new"}, {at(6), false, "new"}},
		},
		{
			name: "open turn stays unfolded, queued steer last, streaming text left out",
			items: []thread.Item{user("go"), text("starting"), tool, {Kind: thread.KindUserMessage, Queued: true, Text: "hold"},
				text("working"), {Kind: thread.KindAssistantText, Streaming: true, Text: "partial"}},
			want: []Message{{at(0), true, "go"}, {at(1), false, "starting\n\nworking"}, {at(3), true, "hold"}},
		},
		{
			name: "unsent rows stay visible without opening a turn, cancelled rows disappear",
			items: []thread.Item{{Kind: thread.KindUserMessage, Unsent: true, Text: "missed"},
				wake, quiet, end, text("one"), {Kind: thread.KindUserMessage, Cancelled: true, Text: "cancelled"}, text("two"), end},
			want: []Message{{at(0), true, "missed"}, {at(4), false, "one\n\ntwo"}},
		},
		{
			name:  "no answer after a tool except a blank block",
			items: []thread.Item{text("hidden"), tool, text("  "), end, wake, tool, note, end},
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			for i := range tc.items {
				tc.items[i].CreatedAt = at(i)
			}
			if got := visibleMessages(tc.items, tc.since); !slices.Equal(got, tc.want) {
				t.Fatalf("visibleMessages = %+v\nwant %+v", got, tc.want)
			}
		})
	}
}

func TestReseedVisibleHistory(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	e.set(on)
	id := e.resident().ID
	e.advance(time.Minute)
	e.threads.PutItems(id,
		thread.Item{ID: "u", Kind: thread.KindUserMessage, Text: "check the release", CreatedAt: e.clock()},
		thread.Item{ID: "a", Kind: thread.KindAssistantText, Text: "private draft", CreatedAt: e.clock()},
		thread.Item{ID: "t", Kind: thread.KindToolCall, CreatedAt: e.clock()},
		thread.Item{ID: "b", Kind: thread.KindAssistantText, Text: "release ready", CreatedAt: e.clock()},
		thread.Item{ID: "e", Kind: thread.KindTurnEnd, CreatedAt: e.clock()},
	)
	if _, err := e.s.Reseed(t.Context()); err != nil {
		t.Fatal(err)
	}
	recent, err := os.ReadFile(filepath.Join(e.dir, seedDir, recentFile))
	if err != nil {
		t.Fatal(err)
	}
	e.mu.Lock()
	prompts := slices.Clone(e.prompts)
	e.mu.Unlock()
	if len(prompts) != 1 {
		t.Fatalf("got %d consolidation prompts, want 1", len(prompts))
	}
	for name, body := range map[string]string{"consolidation": prompts[0], "recent": string(recent), "prefix": e.resident().SeedPrefix} {
		if !strings.Contains(body, "check the release") || !strings.Contains(body, "release ready") || strings.Contains(body, "private draft") {
			t.Errorf("%s has the wrong conversation: %q", name, body)
		}
	}
}
