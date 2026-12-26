package daemontest

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"slices"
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
	ember := at(t, d.command(t, true, "ember.status", nil), "threadId")
	d.command(t, true, "thread.send", map[string]any{"thread": ember, "text": "Hello"}) // its Claude starts with a message
	note := d.Root + "/note.gif"
	if err := os.WriteFile(note, []byte("GIF89a\x01\x00\x01\x00\x00\x00\x00;"), 0o600); err != nil {
		t.Fatal(err)
	}
	d.command(t, true, "thread.send", map[string]any{"thread": ember, "text": "See this", "attachments": note})
	attachment := emberAttachment(t, d, ember)
	key := d.Root + "/.ssh/id_test" // a protected file, which no read gives anybody
	if err := os.MkdirAll(d.Root+"/.ssh", 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(key, []byte("secret"), 0o600); err != nil {
		t.Fatal(err)
	}
	d.command(t, true, "ember.memory.add", map[string]any{"text": "Likes tables", "kind": "personal"})
	talk := d.Root + "/talk.md" // what Ember made in its chat, which only its thread links
	if err := os.WriteFile(talk, []byte("# What we said\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	attached, err := d.runAs(t, ember, "artifact.attach", map[string]any{"path": talk})
	if err != nil {
		t.Fatal(err)
	}
	embers := at(t, attached, "artifact.id")
	start := func(name string) string {
		return at(t, d.command(t, true, "thread.new", map[string]any{"project": project, "prompt": "Hello", "name": name}), "thread.id")
	}
	worker, other := start("Worker"), start("Other")
	shown := openPage(t, d) // which the user trusts
	const cli, plug = v1.CallOrigin_CALL_ORIGIN_CLI, v1.CallOrigin_CALL_ORIGIN_PLUGIN
	claims := map[string]*v1.UiContext{
		"itself":         {Origin: cli, ActiveThreadId: worker},
		"no thread":      {Origin: cli},
		"Ember":          {Origin: cli, ActiveThreadId: ember},
		"another thread": {Origin: cli, ActiveThreadId: other},
		"the window":     {ActiveView: "settings", ActiveThreadId: ember},
		"a plugin":       {Origin: plug, ActiveView: "thread", ActiveThreadId: ember},
	}
	as := d.as(t, worker)
	run := func(t *testing.T, c *client.Client, claim *v1.UiContext, name string, args map[string]any) (string, error) {
		t.Helper()
		return invoke(t, c, &v1.InvokeCommandRequest{Name: name, Context: claim, Yes: true, Confirmed: true}, args)
	}
	// What the worker is refused, whatever it says it is.
	refusals := []struct {
		name, why string
		args      map[string]any
	}{
		{"settings.set", "can only be changed by hand", map[string]any{"key": "update.channel", "value": "tip"}},
		{"page.trust", "only the user can", map[string]any{"path": d.Root + "/page.html", "etag": "e", "action": "trust"}},
		{"plugin.secrets.list", "only the user can", map[string]any{"plugin": "any"}},
		{"plugin.secrets.delete", "only the user can", map[string]any{"plugin": "any", "key": "k"}},
		{"ember.memory.list", "is Ember's own", nil},
		{"ember.followup.answer", "is the user's alone", map[string]any{"id": "p", "decision": "allow"}},
		{"thread.read", "is Ember's chat", map[string]any{"thread": ember}},
		{"thread.read", "is Ember's chat", map[string]any{"thread": ember, "item": "i-1"}},
		{"thread.fork", "is Ember's chat", map[string]any{"thread": ember}},
		{"thread.agents", "is Ember's chat", map[string]any{"thread": ember}},
		{"thread.request", "only its window runs it", map[string]any{"thread": other, "item": "i-1"}},
		{"ember.request.list", "is Ember's own", nil},
		{"ember.archive.list", "is the user's alone", nil},
		{"ember.archive.read", "is the user's alone", map[string]any{"id": "x"}},
		{"file.read", "is in Ember's chat", map[string]any{"path": attachment}},
		{"request.list", "is Ember's chat", map[string]any{"thread": ember}},
		{"artifact.open", "no artifact", map[string]any{"artifact": embers}},
		{"artifact.edit", "no artifact", map[string]any{"artifact": embers, "title": "Seen"}},
		{"artifact.save", "no artifact", map[string]any{"artifact": embers}},
		{"artifact.delete", "no artifact", map[string]any{"artifact": embers}},
		{"thread.artifact.link", "no artifact", map[string]any{"artifact": embers, "thread": worker}},
		{"artifact.list", "no artifact", map[string]any{"artifact": embers}},
		{"artifact.attach", "no file at", map[string]any{"path": talk, "thread": worker}},
		{"file.read", "keys and Code Foundry's own data may not be read", map[string]any{"path": key}},
		{"file.stat", "keys and Code Foundry's own data may not be read", map[string]any{"path": key}},
		// A file it attaches is read as it may read one (api openerFor), in each way to attach one.
		{"composer.stage", "keys and Code Foundry's own data may not be read", map[string]any{"thread": other, "attachments": key}},
		{"composer.open", "keys and Code Foundry's own data may not be read", map[string]any{"attachments": key}},
		{"thread.send", "keys and Code Foundry's own data may not be read", map[string]any{"thread": other, "text": "x", "attachments": key}},
		{"thread.new", "keys and Code Foundry's own data may not be read", map[string]any{"project": project, "prompt": "x", "attachments": key}},
		{"composer.stage", "is Ember's chat", map[string]any{"thread": ember, "text": "x"}},
	}
	// A page's call names its page, which only the window may: one that says it is a page's is refused.
	if _, err := run(t, as, &v1.UiContext{Origin: v1.CallOrigin_CALL_ORIGIN_PAGE, ActiveThreadId: ember}, "thread.list", nil); connect.CodeOf(err) != connect.CodeInvalidArgument {
		t.Errorf("a worker that says it is a page: %v", err)
	}
	for name, claim := range claims {
		t.Run("a worker that says it is "+name, func(t *testing.T) {
			for _, refused := range refusals {
				if res, err := run(t, as, claim, refused.name, refused.args); err == nil || !strings.Contains(err.Error(), refused.why) {
					t.Errorf("%s: %q, %v, want it refused: %s", refused.name, res, err, refused.why)
				}
			}
			if _, err := run(t, as, claim, "thread.send", map[string]any{"thread": other, "text": "From " + name, "reply": "none"}); err != nil {
				t.Errorf("thread.send: %v", err)
			}
			if _, err := run(t, as, claim, "thread.list", nil); err != nil {
				t.Errorf("thread.list: %v", err)
			}
			if res, err := run(t, as, claim, "artifact.list", nil); err != nil || strings.Contains(res, embers) {
				t.Errorf("artifact.list: %q, %v, want it without Ember's", res, err)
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
		res := d.command(t, true, "thread.read", map[string]any{"thread": other})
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

	// The --watch of a read is refused what its command is, in the same words: before the watch,
	// or as its first value when the refusal is the read's own (a protected file).
	t.Run("a watch goes by it too", func(t *testing.T) {
		watch := func(c *client.Client, name string, claim *v1.UiContext, args map[string]any) string {
			ctx, stop := context.WithCancel(t.Context())
			defer stop()
			raw := map[string]string{}
			for k, v := range args {
				raw[k] = v.(string)
			}
			stream, err := c.Command.Watch(ctx, connect.NewRequest(&v1.WatchCommandRequest{Name: name, Args: raw, Context: claim}))
			if err != nil {
				t.Fatal(err)
			}
			for stream.Receive() {
				if m := stream.Msg(); m.Code != "" || m.DataJson != "" {
					return m.Error
				}
			}
			if ce, ok := errors.AsType[*connect.Error](stream.Err()); ok {
				return ce.Message()
			}
			return ""
		}
		watched := 0
		for name, claim := range claims {
			for _, refused := range refusals {
				why := watch(as, refused.name, claim, refused.args)
				if strings.Contains(why, "has no --watch") {
					continue
				}
				_, err := run(t, as, claim, refused.name, refused.args)
				if ce, ok := errors.AsType[*connect.Error](err); !ok || why != ce.Message() || !strings.Contains(why, refused.why) {
					t.Errorf("the worker's watch of %s, as %s: %q, want it refused as its command is: %v", refused.name, name, why, err)
				}
				watched++
			}
			if why := watch(as, "thread.list", claim, nil); why != "" {
				t.Errorf("the list of threads, as %s: %q", name, why)
			}
		}
		if watched < 9*len(claims) {
			t.Errorf("%d watches refused, want at least 9 for each claim", watched)
		}
		if why := watch(d.as(t, ember), "ember.request.list", &v1.UiContext{Origin: cli, ActiveThreadId: ember}, nil); why != "" {
			t.Errorf("Ember's: %q", why)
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
			// What was said before a reset was to be forgotten: the user reads it, Ember does not.
			if _, err := run(t, d.as(t, ember), claim, "ember.archive.list", nil); err == nil || !strings.Contains(err.Error(), "is the user's alone") {
				t.Errorf("ember.archive.list: %v, want it refused", err)
			}
		}
	})

	// Ember's artifact is Ember's and the user's until Ember gives it to a worker: then the worker
	// has it, and is not told that Ember links it.
	t.Run("Ember's artifacts", func(t *testing.T) {
		for who, list := range map[string]func() (string, error){
			"the user": func() (string, error) { return d.run(t, true, "artifact.list", nil) },
			"Ember":    func() (string, error) { return d.runAs(t, ember, "artifact.list", nil) },
			"a page": func() (string, error) {
				res, err := d.Command.Invoke(t.Context(), connect.NewRequest(&v1.InvokeCommandRequest{Name: "artifact.list", Page: shown.ref(), ArgsJson: "{}"}))
				if err != nil {
					return "", err
				}
				return res.Msg.GetResultJson(), nil
			},
		} {
			if res, err := list(); err != nil || strings.Contains(res, embers) != (who != "a page") {
				t.Errorf("artifact.list by %s: %q, %v", who, res, err)
			}
		}
		if _, err := d.runAs(t, ember, "thread.artifact.link", map[string]any{"artifact": embers, "thread": worker}); err != nil {
			t.Fatalf("Ember gives it to the worker: %v", err)
		}
		res, err := d.runAs(t, worker, "artifact.list", map[string]any{"artifact": embers})
		if err != nil || !strings.Contains(res, worker) || strings.Contains(res, ember) {
			t.Errorf("artifact.list by the worker: %q, %v, want it linked by the worker alone", res, err)
		}
		if _, err := d.runAs(t, worker, "artifact.open", map[string]any{"artifact": embers}); err != nil {
			t.Errorf("artifact.open by the worker: %v", err)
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

	t.Run("the user reads Ember's old chats in a terminal", func(t *testing.T) {
		if _, err := run(t, d.Client, &v1.UiContext{Origin: cli}, "ember.archive.list", nil); err != nil {
			t.Errorf("ember.archive.list: %v", err)
		}
	})

	t.Run("a procedure that the CLI does not need", func(t *testing.T) {
		_, err := as.Page.Report(t.Context(), connect.NewRequest(&v1.ReportPageRequest{}))
		if connect.CodeOf(err) != connect.CodePermissionDenied || !strings.Contains(err.Error(), "code-foundry commands") {
			t.Errorf("Page.Report: %v", err)
		}
	})
}

// emberAttachment is the path of the file that the user's last message to Ember has.
func emberAttachment(t *testing.T, d *Daemon, ember string) string {
	t.Helper()
	var got struct {
		Items []struct {
			Message struct {
				Attachments []string `json:"attachments"`
			} `json:"message"`
		} `json:"items"`
	}
	if err := json.Unmarshal([]byte(d.command(t, true, "thread.read", map[string]any{"thread": ember})), &got); err != nil {
		t.Fatal(err)
	}
	for _, it := range slices.Backward(got.Items) {
		if len(it.Message.Attachments) > 0 {
			return it.Message.Attachments[0]
		}
	}
	t.Fatal("Ember's chat has no attachment")
	return ""
}
