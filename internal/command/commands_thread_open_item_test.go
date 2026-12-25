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

// thread.open --item and --agent do not move what the user is reading unless they are taken
// there: from a thread without --focus, a thread on screen is left as it is and the answer
// names --focus; one that is not on screen gets the item, or the run for when the user next
// selects it. With --focus, or from the user, both show as before.
func TestThreadOpenKeepsPlace(t *testing.T) {
	b := bus.New()
	fake := threadtest.New(b)
	reg := newRegistry()
	emit := &commandtest.Emitter{Delivered: 1, OpenWindows: 1}
	store := layouttest.New(nil)
	store.Put(seeded())
	onScreen := false
	viewed := func(id string) bool { return onScreen && id == "s1" }
	if err := command.RegisterLayout(reg, command.LayoutDeps{Layout: store, Thread: api.NewThread(fake, b), Emitter: emit, Viewed: viewed}); err != nil {
		t.Fatal(err)
	}
	fake.Put(thread.Thread{ID: "s1", Name: "fix", State: thread.StateConnected})
	fake.PutItems("s1", thread.Item{ID: "u1", Kind: thread.KindUserMessage, Text: "fix it"})
	fake.PutAgents("s1", thread.AgentRun{ID: "a7f30c1d", ToolUseID: "toolu_1", Description: "PR 1", SpawnDepth: 1, Status: thread.AgentDone})
	user := command.Context{Origin: command.OriginCLI}
	fromThread := command.Context{Origin: command.OriginCLI, ActiveThreadID: "s-other"}
	tests := []struct {
		name     string
		ctx      command.Context
		onScreen bool
		args     map[string]string
		// shown: an intent goes out; later: the run waits for the thread's selection.
		shown, later bool
		said         string
	}{
		{"a thread's item, on screen", fromThread, true, map[string]string{"item": "u1"}, false, false, "item u1 not shown"},
		{"a thread's item, off screen", fromThread, false, map[string]string{"item": "u1"}, true, false, "at item u1 once the thread shows"},
		{"a thread's item with --focus", fromThread, true, map[string]string{"item": "u1", "focus": "true"}, true, false, "; at item u1"},
		{"the user's item, on screen", user, true, map[string]string{"item": "u1"}, true, false, "; at item u1"},
		{"the user's item with --focus=false, on screen", user, true, map[string]string{"item": "u1", "focus": "false"}, false, false, "item u1 not shown"},
		{"a thread's run, on screen", fromThread, true, map[string]string{"agent": "a7f30c1d"}, false, false, "subagent run a7f30c1d not shown"},
		{"a thread's run, off screen", fromThread, false, map[string]string{"agent": "a7f30c1d"}, true, true, "shows when the user next selects the thread"},
		{"a thread's run with --focus", fromThread, true, map[string]string{"agent": "a7f30c1d", "focus": "true"}, true, false, "; showing subagent run a7f30c1d"},
		{"the user's run, on screen", user, true, map[string]string{"agent": "a7f30c1d"}, true, false, "; showing subagent run a7f30c1d"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			onScreen = tt.onScreen
			args := map[string]string{"thread": "s1"}
			for k, v := range tt.args {
				args[k] = v
			}
			before := len(emit.Intents())
			res, err := reg.Invoke(context.Background(), tt.ctx, "thread.open", args)
			if err != nil {
				t.Fatal(err)
			}
			if !strings.Contains(res.Message, tt.said) {
				t.Errorf("message = %q, want %q in it", res.Message, tt.said)
			}
			if !tt.shown && !strings.Contains(res.Message, "--focus") {
				t.Errorf("message = %q: names no --focus", res.Message)
			}
			var item, run int
			var later bool
			for _, in := range emit.Intents()[before:] {
				if in.GetShowThreadItem() != nil {
					item++
				}
				if r := in.GetShowAgentRun(); r != nil {
					run++
					later = r.GetWhenSelected()
				}
			}
			if shown := item+run > 0; shown != tt.shown || later != tt.later {
				t.Errorf("shown %v (item %d, run %d), later %v; want shown %v, later %v", shown, item, run, later, tt.shown, tt.later)
			}
		})
	}
}
