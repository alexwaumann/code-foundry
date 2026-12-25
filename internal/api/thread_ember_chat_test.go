package api_test

import (
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/api"
	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/internal/store/thread/threadtest"
)

// thread read and search (its prompts too) by another thread, a page or a plugin give nothing of what the
// user and Ember say to each other; the user and Ember get it all, and the others every other
// thread.
func TestEmberChatKeptFromCommands(t *testing.T) {
	b := bus.New()
	store := threadtest.New(b)
	store.Put(thread.Thread{ID: "s-ember", Name: "Ember", Kind: thread.KindResident, ResidentName: "ember"})
	store.Put(thread.Thread{ID: "s-work", Name: "Work"})
	store.PutItems("s-ember", thread.Item{ID: "e-1", Kind: thread.KindUserMessage, Text: "secret plans"})
	store.PutItems("s-work", thread.Item{ID: "w-1", Kind: thread.KindUserMessage, Text: "public plans"})
	emberThread, work := thread.Thread{ID: "s-ember", Name: "Ember"}, thread.Thread{ID: "s-work", Name: "Work"}
	store.SetSearch(thread.SearchResult{
		Threads: []thread.ThreadNameMatch{{Thread: emberThread}, {Thread: work}}, TotalNames: 2, TotalThreads: 2, TotalHits: 2,
		Groups: []thread.SearchGroup{{Thread: emberThread, TotalHits: 1, Hits: []thread.SearchHit{{ThreadID: "s-ember", ItemID: "e-1"}}}, {Thread: work, TotalHits: 1, Hits: []thread.SearchHit{{ThreadID: "s-work", ItemID: "w-1"}}}},
	})
	store.SetPrompts(thread.SentPrompt{ThreadID: "s-ember", ThreadName: "Ember", Text: "secret plans"}, thread.SentPrompt{ThreadID: "s-work", ThreadName: "Work", Text: "public plans"})
	h := api.NewThread(store, b)
	reg := command.NewRegistry()
	if err := command.RegisterThread(reg, h); err != nil {
		t.Fatal(err)
	}
	if err := command.RegisterThreadLifecycle(reg, h, &commandtest.Emitter{}); err != nil {
		t.Fatal(err)
	}
	user, ember := command.Context{Origin: command.OriginCLI}, command.Context{Origin: command.OriginCLI}.ByAgent("s-ember")
	others := map[string]command.Context{
		"another thread": command.Context{Origin: command.OriginCLI}.ByAgent("s-work"),
		"a page":         {Origin: command.OriginPage},
		"a plugin":       {Origin: command.OriginPlugin},
	}
	run := func(c command.Context, name string, args map[string]string) (string, error) {
		res, err := reg.Invoke(t.Context(), c, name, args)
		return res.Message, err
	}
	for _, c := range []command.Context{user, ember} {
		if got, err := run(c, "thread.read", map[string]string{"thread": "s-ember"}); err != nil || !strings.Contains(got, "secret") {
			t.Errorf("%+v: read %q, %v", c, got, err)
		}
		if got, err := run(c, "thread.search", map[string]string{"query": "plans"}); err != nil || !strings.Contains(got, "Ember") {
			t.Errorf("%+v: search %q, %v", c, got, err)
		}
		if got, err := run(c, "thread.search", map[string]string{"role": "user"}); err != nil || !strings.Contains(got, "secret") {
			t.Errorf("%+v: prompts %q, %v", c, got, err)
		}
	}
	for who, c := range others {
		if got, err := run(c, "thread.read", map[string]string{"thread": "s-ember"}); err == nil || !strings.Contains(err.Error(), "Ember's chat") {
			t.Errorf("%s: read %q, %v", who, got, err)
		}
		if got, err := run(c, "thread.read", map[string]string{"thread": "s-work"}); err != nil || !strings.Contains(got, "public") {
			t.Errorf("%s: read of another %q, %v", who, got, err)
		}
		if got, err := run(c, "thread.search", map[string]string{"query": "plans"}); err != nil || strings.Contains(got, "Ember") || !strings.Contains(got, "Work") {
			t.Errorf("%s: search %q, %v", who, got, err)
		}
		if got, err := run(c, "thread.search", map[string]string{"role": "user"}); err != nil || strings.Contains(got, "secret") || !strings.Contains(got, "public") {
			t.Errorf("%s: prompts %q, %v", who, got, err)
		}
	}
}
