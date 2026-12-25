package pageop_test

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// thread.request has a request whole with the lines of the terminal it asks to read, and those
// lines are the window's: no public record has them, though each has the request.
func TestThreadRequestHasTheTerminalAlone(t *testing.T) {
	d := threadDeps()
	d.store.Put(thread.Thread{ID: "s-1"})
	const line = "export TOKEN=only-for-the-user"
	d.store.PutItems("s-1",
		thread.Item{ID: "t", Kind: thread.KindAssistantText, Text: "Let me look"},
		thread.Item{ID: "ask", Kind: thread.KindPermission, Request: &thread.Request{
			RequestID: "rq-1", ToolName: "terminal.text", State: thread.RequestPending, InputJSON: `{}`,
			App: &thread.AppRequest{Action: "terminal.text", Summary: "Read zsh", Allow: "Allow", Deny: "Deny",
				Terminal: &thread.AppTerminal{Name: "zsh", Folder: "~/app", Command: "make", Tail: []string{"ok", line}}},
		}},
		thread.Item{ID: "perm", Kind: thread.KindPermission, Request: &thread.Request{
			RequestID: "rq-2", ToolName: "Bash", State: thread.RequestPending, InputJSON: `{"command":"git push"}`,
			SuggestionsJSON: `[{"type":"addRules","rules":[{"toolName":"Bash","ruleContent":"git push:*"}],"behavior":"allow","destination":"session"}]`,
		}},
	)
	m := manager(t, d.Deps)

	v := m.ReadArtifactResource(t.Context(), "thread.request", `{"thread":"s-1","item":"ask"}`)
	var got pageapi.ThreadRequestDetail
	if err := json.Unmarshal(v.Data, &got); err != nil {
		t.Fatal(err, v.Err)
	}
	if got.Item.ID != "ask" || got.Item.Request == nil || got.Item.Request.App == nil || got.Terminal == nil || strings.Join(got.Terminal.Tail, "\n") != "ok\n"+line {
		t.Errorf("the request: %s", v.Data)
	}
	v, got = m.ReadArtifactResource(t.Context(), "thread.request", `{"thread":"s-1","item":"perm"}`), pageapi.ThreadRequestDetail{}
	if err := json.Unmarshal(v.Data, &got); err != nil {
		t.Fatal(err, v.Err)
	}
	if r := got.Item.Request; got.Terminal != nil || r == nil || len(r.Suggestions) != 1 || r.Suggestions[0].Rules[0].Content != "git push:*" {
		t.Errorf("a tool's request: %s", v.Data)
	}
	for args, code := range map[string]pageapi.ErrorCode{
		`{"thread":"s-1","item":"t"}`:    pageapi.NotFound, // no request
		`{"thread":"s-1","item":"gone"}`: pageapi.NotFound,
		`{"thread":"s-1","item":" "}`:    pageapi.Invalid,
	} {
		if v := m.ReadArtifactResource(t.Context(), "thread.request", args); plugin.ReadErrorCode(v.Err) != code {
			t.Errorf("%s: %v, want %s", args, v.Err, code)
		}
	}

	for _, read := range []struct{ name, args string }{
		{"thread.read", `{"thread":"s-1"}`},
		{"thread.read", `{"thread":"s-1","full":true}`},
		{"thread.read", `{"thread":"s-1","item":"ask"}`},
		{"thread.list", `{}`},
	} {
		v := m.ReadArtifactResource(t.Context(), read.name, read.args)
		if v.Err != nil || !strings.Contains(string(v.Data), "rq-1") {
			t.Fatalf("%s %s has no request: %s %v", read.name, read.args, v.Data, v.Err)
		}
		if strings.Contains(string(v.Data), line) || strings.Contains(string(v.Data), `"tail"`) {
			t.Errorf("%s %s has the terminal's lines: %s", read.name, read.args, v.Data)
		}
	}
}
