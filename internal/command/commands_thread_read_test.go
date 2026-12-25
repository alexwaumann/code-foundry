package command_test

import (
	"context"
	"errors"
	"strings"
	"testing"

	"connectrpc.com/connect"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func TestThreadRead(t *testing.T) {
	reg, fake := newThreadRegistry(t)
	var items []thread.Item
	for i, text := range []string{"one", "two", "three", "four", "five"} {
		kind := thread.KindAssistantText
		if i%2 == 0 {
			kind = thread.KindUserMessage
		}
		items = append(items, thread.Item{ID: "i" + string(rune('1'+i)), Kind: kind, Text: text})
	}
	fake.PutItems("s1", items...)
	read := func(args map[string]string) (command.Result, error) {
		args["thread"] = "s1"
		return reg.Invoke(context.Background(), command.Context{}, "thread.read", args)
	}
	tests := []struct {
		name                string
		args                map[string]string
		want                string
		before, after, mark string
	}{
		{name: "the last 20", args: map[string]string{}, want: "#1 you: one\n#2 claude: two\n#3 you: three\n#4 claude: four\n#5 you: five", mark: "i5"},
		{name: "the last 2", args: map[string]string{"limit": "2"}, want: "(earlier: --before i4)\n#4 claude: four\n#5 you: five", before: "i4", mark: "i5"},
		{name: "before its before", args: map[string]string{"before": "i4", "limit": "2"}, want: "(earlier: --before i2)\n#2 claude: two\n#3 you: three", before: "i2", after: "i3", mark: "i3"},
		{name: "before an ordinal, the rest", args: map[string]string{"before": "#2"}, want: "#1 you: one", after: "i1", mark: "i1"},
		{name: "nothing before", args: map[string]string{"before": "i1"}, want: "(nothing before i1)"},
		{name: "after an ordinal, one", args: map[string]string{"after": "2", "limit": "1"}, want: "#3 you: three\n(more: --after i3 reads on)", before: "i3", after: "i3", mark: "i3"},
		{name: "after its after", args: map[string]string{"after": "i3"}, want: "#4 claude: four\n#5 you: five", before: "i4", mark: "i5"},
		{name: "nothing new", args: map[string]string{"after": "i5"}, want: "(nothing after i5 yet)", mark: "i5"},
		{name: "a kind", args: map[string]string{"kinds": "assistant-text"}, want: "#2 claude: two\n#4 claude: four", mark: "i4"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			res, err := read(tt.args)
			if err != nil {
				t.Fatal(err)
			}
			if res.Message != tt.want {
				t.Errorf("message =\n%s\nwant\n%s", res.Message, tt.want)
			}
			p, ok := res.JSON.(pageapi.TranscriptPage)
			if !ok || p.Before != tt.before || p.After != tt.after || p.Mark != tt.mark || len(p.ETag) != 16 {
				t.Errorf("JSON = %v", res.JSON)
			}
		})
	}
	if _, err := read(map[string]string{"after": "nope"}); connect.CodeOf(err) != connect.CodeNotFound {
		t.Errorf("unknown after: %v", err)
	}
	if _, err := read(map[string]string{"after": "i1", "before": "i3"}); !errors.Is(err, command.ErrInvalidArgs) {
		t.Errorf("before and after: %v", err)
	}
	if _, err := read(map[string]string{"limit": "-1"}); !errors.Is(err, command.ErrInvalidArgs) {
		t.Errorf("negative limit: %v", err)
	}
	if c, _ := reg.Get("thread.read"); !c.NoKeybinding || !strings.Contains(c.Description, "{items, before, after, mark, etag}") {
		t.Errorf("thread.read = %+v", c)
	}
}

// TestThreadReadSubagent: a subagent's items are tagged [subagent], not only indented, so
// a reader (agent search's run) does not take one for the thread's own message.
func TestThreadReadSubagent(t *testing.T) {
	reg, fake := newThreadRegistry(t)
	fake.PutItems("s1",
		thread.Item{ID: "i1", Kind: thread.KindUserMessage, Text: "look into the poller"},
		thread.Item{ID: "i2", Kind: thread.KindToolCall, Tool: &thread.ToolCall{Name: "Agent", InputJSON: `{"description":"poller"}`, Status: thread.ToolDone}},
		thread.Item{ID: "i3", Kind: thread.KindAssistantText, Text: "The poller refetches\non every rerun.", ParentToolUseID: "toolu_1"},
		thread.Item{ID: "i4", Kind: thread.KindToolCall, Tool: &thread.ToolCall{Name: "Read", InputJSON: `{"file_path":"poll.go"}`, Status: thread.ToolDone, Output: "package poll"}, ParentToolUseID: "toolu_1"},
		thread.Item{ID: "i5", Kind: thread.KindAssistantText, Text: "It refetches on every rerun."},
	)
	for _, full := range []string{"false", "true"} {
		res, err := reg.Invoke(context.Background(), command.Context{}, "thread.read", map[string]string{"thread": "s1", "full": full})
		if err != nil {
			t.Fatal(err)
		}
		text := "The poller refetches …"
		if full == "true" {
			text = "The poller refetches\non every rerun."
		}
		want := "#1 you: look into the poller\n" +
			`#2 tool Agent [done] {"description":"poller"}` + "\n" +
			"    #3 [subagent] claude: " + text + "\n" +
			`    #4 [subagent] tool Read [done] {"file_path":"poll.go"}` + "\n" +
			"        → package poll\n" +
			"#5 claude: It refetches on every rerun."
		if res.Message != want {
			t.Errorf("full=%s: message =\n%s\nwant\n%s", full, res.Message, want)
		}
	}
}
