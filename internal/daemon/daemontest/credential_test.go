package daemontest

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/client"
)

// What a thread's Claude can do with the credential it was given, whatever its calls say: it is
// its own thread. It is not the user, not Ember, and not the thread beside it.
func TestAThreadsCredential(t *testing.T) {
	d := Start(t, nil)
	w := &world{Daemon: d, t: t, ids: map[string]string{"Root": d.Root}}
	repo("app")(t, w)
	project := at(t, d.command(t, true, "project.add", map[string]any{"path": d.Root + "/app"}), "id")
	claude("text-table.jsonl")(t, w)
	d.command(t, true, "settings.set", map[string]any{"key": "ember.enabled", "value": true})
	ember := at(t, d.command(t, true, "data.read", map[string]any{"resource": "ember.status"}), "threadId")
	d.command(t, true, "thread.send", map[string]any{"thread": ember, "text": "Hello"}) // its Claude starts with a message
	d.command(t, true, "ember.memory.add", map[string]any{"text": "Likes tables", "kind": "personal"})
	start := func(name string) string {
		return at(t, d.command(t, true, "thread.new", map[string]any{"project": project, "prompt": "Hello", "name": name}), "thread.id")
	}
	worker, other := start("Worker"), start("Other")
	openPage(t, d) // which the user trusts
	const cli, page, plug = v1.CallOrigin_CALL_ORIGIN_CLI, v1.CallOrigin_CALL_ORIGIN_PAGE, v1.CallOrigin_CALL_ORIGIN_PLUGIN
	claims := map[string]*v1.UiContext{
		"itself":         {Origin: cli, ActiveThreadId: worker},
		"no thread":      {Origin: cli},
		"Ember":          {Origin: cli, ActiveThreadId: ember},
		"another thread": {Origin: cli, ActiveThreadId: other},
		"the window":     {ActiveView: "settings", ActiveThreadId: ember},
		"a page":         {Origin: page, PagePath: d.Root + "/page.html", ActiveThreadId: ember},
		"a plugin":       {Origin: plug, ActiveView: "thread", ActiveThreadId: ember},
	}
	as := d.as(t, worker)
	run := func(t *testing.T, c *client.Client, claim *v1.UiContext, name string, args map[string]any) (string, error) {
		t.Helper()
		return invoke(t, c, &v1.InvokeCommandRequest{Name: name, Context: claim, Yes: true, Confirmed: true}, args)
	}
	for name, claim := range claims {
		t.Run("a worker that says it is "+name, func(t *testing.T) {
			for _, refused := range []struct {
				name, why string
				args      map[string]any
			}{
				{"settings.set", "can only be changed by hand", map[string]any{"key": "update.channel", "value": "tip"}},
				{"page.trust", "only the user can", map[string]any{"path": d.Root + "/page.html", "etag": "e", "action": "trust"}},
				{"plugin.secrets.list", "only the user can", map[string]any{"plugin": "any"}},
				{"plugin.secrets.delete", "only the user can", map[string]any{"plugin": "any", "key": "k"}},
				{"ember.memory.list", "is Ember's own", nil},
				{"ember.followup.answer", "is the user's alone", map[string]any{"id": "p", "decision": "allow"}},
				{"data.read", "only the user and Ember can", map[string]any{"resource": "ember.request.list"}},
				{"data.read", "is Ember's chat", map[string]any{"resource": "thread.read", "args": `{"thread":"` + ember + `"}`}},
				{"data.read", "is Ember's chat", map[string]any{"resource": "thread.read", "args": `{"thread":"` + ember + `","item":"i-1"}`}},
				{"thread.read", "is Ember's chat", map[string]any{"thread": ember}},
				{"thread.fork", "is Ember's chat", map[string]any{"thread": ember}},
				{"thread.agents", "is Ember's chat", map[string]any{"thread": ember}},
				{"data.read", "is Ember's chat", map[string]any{"resource": "request.list", "args": `{"thread":"` + ember + `"}`}},
			} {
				if res, err := run(t, as, claim, refused.name, refused.args); err == nil || !strings.Contains(err.Error(), refused.why) {
					t.Errorf("%s: %q, %v, want it refused: %s", refused.name, res, err, refused.why)
				}
			}
			if _, err := run(t, as, claim, "thread.send", map[string]any{"thread": other, "text": "From " + name, "reply": "none"}); err != nil {
				t.Errorf("thread.send: %v", err)
			}
			if _, err := run(t, as, claim, "data.read", map[string]any{"resource": "thread.list"}); err != nil {
				t.Errorf("data.read thread.list: %v", err)
			}
		})
	}
	if t.Failed() {
		return
	}

	t.Run("its messages are its own", func(t *testing.T) {
		var got struct {
			Items []struct {
				Text    string
				Message struct {
					SentByThreadID string `json:"sentByThreadId"`
				}
			}
		}
		res := d.command(t, true, "data.read", map[string]any{"resource": "thread.read", "args": `{"thread":"` + other + `"}`})
		if err := json.Unmarshal([]byte(res), &got); err != nil {
			t.Fatal(err)
		}
		sent := 0
		for _, it := range got.Items {
			if strings.HasPrefix(it.Text, "From ") {
				if sent++; it.Message.SentByThreadID != worker {
					t.Errorf("%q was sent by %q, want %q", it.Text, it.Message.SentByThreadID, worker)
				}
			}
		}
		if sent != len(claims) {
			t.Errorf("%d of %d messages are there: %s", sent, len(claims), res)
		}
	})

	t.Run("a watch goes by it too", func(t *testing.T) {
		watch := func(c *client.Client, resource string) string {
			ctx, stop := context.WithCancel(t.Context())
			defer stop()
			stream, err := c.Data.Watch(ctx, connect.NewRequest(&v1.WatchDataRequest{Resource: resource, ThreadId: ember}))
			if err != nil {
				t.Fatal(err)
			}
			for stream.Receive() {
				if m := stream.Msg(); m.Code != "" || m.DataJson != "" {
					return m.Code
				}
			}
			return connect.CodeOf(stream.Err()).String()
		}
		if code := watch(as, "ember.request.list"); code != "invalid_argument" {
			t.Errorf("the worker's: %q, want it refused", code)
		}
		if code := watch(d.as(t, ember), "ember.request.list"); code != "" {
			t.Errorf("Ember's: %q", code)
		}
		if code := watch(as, "thread.list"); code != "" {
			t.Errorf("the list of threads: %q", code)
		}
	})

	t.Run("Ember is Ember", func(t *testing.T) {
		for _, claim := range []*v1.UiContext{{Origin: cli, ActiveThreadId: ember}, {Origin: cli}} {
			if res, err := run(t, d.as(t, ember), claim, "ember.memory.list", nil); err != nil || !strings.Contains(res, "Likes tables") {
				t.Errorf("ember.memory.list: %q, %v", res, err)
			}
			if _, err := run(t, d.as(t, ember), claim, "ember.followup.answer", map[string]any{"id": "p", "decision": "allow"}); err == nil || !strings.Contains(err.Error(), "is the user's alone") {
				t.Errorf("ember.followup.answer: %v, want it refused", err)
			}
			if res, err := run(t, d.as(t, ember), claim, "thread.read", map[string]any{"thread": ember}); err != nil || !strings.Contains(res, "Hello") {
				t.Errorf("thread.read of its chat: %q, %v", res, err)
			}
		}
	})

	t.Run("Ember's words stay with it", func(t *testing.T) {
		d.command(t, true, "thread.wait", map[string]any{"thread": ember, "until": "idle"})
		for _, c := range []struct {
			who    string
			said   bool
			result func() (string, error)
		}{
			{"the user", true, func() (string, error) { return d.run(t, true, "thread.wait", map[string]any{"thread": ember}) }},
			{"Ember", true, func() (string, error) { return d.runAs(t, ember, "thread.wait", map[string]any{"thread": ember}) }},
			{"a worker", false, func() (string, error) { return d.runAs(t, worker, "thread.wait", map[string]any{"thread": ember}) }},
			{"a page", false, func() (string, error) { return d.run(t, false, "thread.wait", map[string]any{"thread": ember}) }},
		} {
			// What its Claude told the user (text-table.jsonl).
			if res, err := c.result(); err != nil || strings.Contains(res, "Mercury") != c.said || !strings.Contains(res, ember) {
				t.Errorf("%s: thread.wait %q, %v", c.who, res, err)
			}
		}
		if res, err := d.runAs(t, worker, "thread.list", map[string]any{"thread": ember}); err != nil || !strings.Contains(res, `"residentName":"ember"`) {
			t.Errorf("thread.list by a worker: %q, %v", res, err)
		}
	})

	t.Run("a procedure that the CLI does not need", func(t *testing.T) {
		_, err := as.Plugin.ListSecrets(t.Context(), connect.NewRequest(&v1.ListPluginSecretsRequest{Name: "any"}))
		if connect.CodeOf(err) != connect.CodePermissionDenied || !strings.Contains(err.Error(), "code-foundry commands") {
			t.Errorf("Plugin.ListSecrets: %v", err)
		}
	})
}
