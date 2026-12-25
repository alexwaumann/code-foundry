package api_test

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/api"
	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/internal/store/thread/threadtest"
)

// Another thread, a page and a plugin see Ember's name and status, and none of its words: thread
// wait gives a thread the answer that Ember sent it rather than what Ember last told the user,
// thread get leaves out what it asks and works on, and thread fork and thread items refuse.
func TestEmberWordsKeptFromCommands(t *testing.T) {
	b := bus.New()
	store := threadtest.New(b)
	store.Put(thread.Thread{ID: "s-ember", Name: "Ember", Kind: thread.KindResident, ResidentName: "ember",
		State: thread.StateConnected, Status: thread.StatusIdle, StatusReason: "at prompt"})
	store.Put(thread.Thread{ID: "s-work", Name: "Work"})
	store.PutItems("s-ember",
		thread.Item{ID: "e-1", Kind: thread.KindUserMessage, Text: "From thread Work: which branch?"},
		thread.Item{ID: "e-2", Kind: thread.KindAssistantText, Text: "secret plans for the user"},
		thread.Item{ID: "e-3", Kind: thread.KindTurnEnd},
	)
	store.PutItems("s-work",
		thread.Item{ID: "w-1", Kind: thread.KindNote, Text: "Sent to Ember", Sent: &thread.SentMessage{ToThreadID: "s-ember", Reply: thread.ReplyWanted, ReplyItemID: "w-2"}},
		thread.Item{ID: "w-2", Kind: thread.KindUserMessage, Text: "From thread Ember: use main"},
	)
	h := api.NewThread(store, b)
	reg := command.NewRegistry()
	if err := command.RegisterThread(reg, h); err != nil {
		t.Fatal(err)
	}
	if err := command.RegisterThreadLifecycle(reg, h, &commandtest.Emitter{}); err != nil {
		t.Fatal(err)
	}
	cli := command.Context{Origin: command.OriginCLI}
	run := func(c command.Context, name string, args map[string]string) (string, error) {
		res, err := reg.Invoke(t.Context(), c, name, args)
		return res.Message, err
	}
	for _, tc := range []struct {
		who  string
		c    command.Context
		said string // what thread.wait says Ember said
	}{
		{"the user", cli, "secret plans"},
		{"Ember", cli.ByAgent("s-ember"), "secret plans"},
		{"the thread that asked it", cli.ByAgent("s-work"), "use main"},
		{"another thread", cli.ByAgent("s-other"), ""},
		{"a page", command.Context{Origin: command.OriginPage}, ""},
		{"a plugin", command.Context{Origin: command.OriginPlugin}, ""},
	} {
		got, err := run(tc.c, "thread.wait", map[string]string{"id": "s-ember"})
		if err != nil || strings.Contains(got, "secret") != (tc.said == "secret plans") || (tc.said != "" && !strings.Contains(got, tc.said)) {
			t.Errorf("%s: thread.wait %q, %v, want it to say %q", tc.who, got, err, tc.said)
		}
	}

	store.Put(thread.Thread{ID: "s-ember", Name: "Ember", Kind: thread.KindResident, ResidentName: "ember",
		State: thread.StateConnected, Status: thread.StatusBusy, StatusReason: "working", BusyTool: "Bash git push secret-remote",
		BackgroundShells: []thread.BackgroundShell{{TaskID: "b1", Description: "secret watch", Command: "tail -f secret.log"}},
		Report:           thread.Report{Status: thread.ReportProgress, Summary: "secret progress"}})
	for _, c := range []command.Context{cli, cli.ByAgent("s-ember")} {
		if got, err := run(c, "thread.get", map[string]string{"id": "s-ember"}); err != nil || !strings.Contains(got, "secret") {
			t.Errorf("%+v: thread.get %q, %v", c, got, err)
		}
	}
	for _, c := range []command.Context{cli.ByAgent("s-work"), {Origin: command.OriginPage}} {
		got, err := reg.Invoke(t.Context(), c, "thread.get", map[string]string{"id": "s-ember"})
		js, _ := json.Marshal(got.JSON)
		if err != nil || strings.Contains(got.Message, "secret") || strings.Contains(string(js), "secret") || !strings.Contains(got.Message, "Ember") || !strings.Contains(string(js), `"busyTool":"Bash"`) {
			t.Errorf("%+v: thread.get %q %s, %v", c, got.Message, js, err)
		}
		if res, err := run(c, "thread.fork", map[string]string{"thread": "s-ember"}); err == nil || !strings.Contains(err.Error(), "Ember's chat") {
			t.Errorf("%+v: thread.fork %q, %v", c, res, err)
		}
	}
}
