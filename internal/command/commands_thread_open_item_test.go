package command_test

import (
	"context"
	"errors"
	"strings"
	"testing"

	"connectrpc.com/connect"

	"github.com/alexwaumann/code-foundry/internal/api"
	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/internal/store/layout/layouttest"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/internal/store/thread/threadtest"
)

// thread.open --item opens the thread and scrolls it to one of its items, named by its id or
// its ordinal, after the tab's own change: the windows learn which item by its id.
func TestThreadOpenItem(t *testing.T) {
	b := bus.New()
	fake := threadtest.New(b)
	reg := newRegistry()
	emit := &commandtest.Emitter{Delivered: 1, OpenWindows: 1}
	store := layouttest.New(nil)
	store.Put(seeded())
	if err := command.RegisterLayout(reg, command.LayoutDeps{Layout: store, Thread: api.NewThread(fake, b), Emitter: emit}); err != nil {
		t.Fatal(err)
	}
	fake.Put(thread.Thread{ID: "s1", Name: "fix", State: thread.StateConnected})
	fake.PutItems("s1",
		thread.Item{ID: "u1", Kind: thread.KindUserMessage, Text: "fix it"},
		thread.Item{ID: "t1", Kind: thread.KindAssistantText, Text: "fixed"},
		thread.Item{ID: "e1", Kind: thread.KindTurnEnd},
	)
	tests := []struct {
		name    string
		args    map[string]string
		want    string
		errCode connect.Code
		// The argument a refusal of its usage names.
		usage string
	}{
		{name: "by id", args: map[string]string{"item": "t1"}, want: "t1"},
		{name: "by ordinal", args: map[string]string{"item": "#1"}, want: "u1"},
		{name: "by bare ordinal", args: map[string]string{"item": "3"}, want: "e1"},
		{name: "not the thread's", args: map[string]string{"item": "zz"}, errCode: connect.CodeNotFound},
		{name: "past the last", args: map[string]string{"item": "#9"}, errCode: connect.CodeNotFound},
		{name: "with --agent", args: map[string]string{"item": "t1", "agent": "a1"}, usage: "item"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			before, rev := len(emit.Intents()), store.Snapshot().Rev
			args := map[string]string{"thread": "s1"}
			for k, v := range tt.args {
				args[k] = v
			}
			res, err := reg.Invoke(context.Background(), command.Context{}, "thread.open", args)
			if tt.errCode != 0 || tt.usage != "" {
				var ce *connect.Error
				var ae *command.ArgError
				switch {
				case tt.usage != "" && (!errors.As(err, &ae) || ae.Arg != tt.usage):
					t.Fatalf("err = %v, want a refusal of --%s", err, tt.usage)
				case tt.errCode != 0 && (!errors.As(err, &ce) || ce.Code() != tt.errCode):
					t.Fatalf("err = %v, want code %v", err, tt.errCode)
				}
				// Refused before the tab opens: nothing moves, nothing is said to a window.
				if len(emit.Intents()) != before || store.Snapshot().Rev != rev {
					t.Errorf("emitted or changed the layout on error")
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if !strings.Contains(res.Message, "; at item "+tt.want) {
				t.Errorf("message = %q", res.Message)
			}
			got := emit.Intents()
			if len(got) != before+1 {
				t.Fatalf("intents = %v", got)
			}
			show := got[len(got)-1].GetShowThreadItem()
			if show.GetThreadId() != "s1" || show.GetItemId() != tt.want {
				t.Errorf("intent = %v, want s1/%s", show, tt.want)
			}
		})
	}
}
