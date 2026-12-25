package daemontest

import (
	"encoding/json"
	"testing"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
)

// A page's action runs in the thread that the window says the page is of, and is asked what
// that thread would be: putting another thread in auto asks the page of a supervised thread
// first. A thread the daemon does not know, or an archived one, is no thread, and a page of no
// thread is held to a new thread's mode (auto), which asks nothing.
func TestAPageActsInItsThread(t *testing.T) {
	d := Start(t, nil)
	claude("text-table.jsonl", "text-table.jsonl")(t, &world{Daemon: d})
	p := openPage(t, d)
	newThread := func(name string) string {
		var made struct {
			Thread struct {
				ID string `json:"id"`
			} `json:"thread"`
		}
		res, err := p.act(t, "thread.new", map[string]any{"noProject": true, "prompt": "Hello", "name": name, "permission": "supervised", "focus": false})
		if err == nil {
			err = json.Unmarshal([]byte(res), &made)
		}
		if err != nil || made.Thread.ID == "" {
			t.Fatalf("thread.new: %s, %v", res, err)
		}
		return made.Thread.ID
	}
	own, other := newThread("Own"), newThread("Other")
	loosen := map[string]any{"thread": other, "permission": "auto"}

	if !p.asks(t, own, "thread.edit", loosen) {
		t.Error("the page of a supervised thread puts another in auto unasked")
	}
	for _, tt := range []struct{ name, thread string }{
		{"a thread that is not there", "t-nope"},
		{"an archived thread", own},
	} {
		if tt.thread == own {
			d.command(t, true, "thread.archive", map[string]any{"thread": own})
		}
		d.command(t, true, "thread.edit", map[string]any{"thread": other, "permission": "supervised"})
		if p.asks(t, tt.thread, "thread.edit", loosen) {
			t.Errorf("the page of %s is asked, where a page of no thread is not", tt.name)
		}
	}
}

// asks reports whether the page's action, run in thread, waits for the user's yes. One that
// does is withdrawn; one that does not has run to its end.
func (p *page) asks(t *testing.T, thread, name string, args map[string]any) bool {
	t.Helper()
	b, err := json.Marshal(args)
	if err != nil {
		t.Fatal(err)
	}
	stream, err := p.d.Page.InvokeArtifactAction(t.Context(), connect.NewRequest(&v1.InvokeArtifactActionRequest{
		Path: p.doc.Path, ArtifactId: p.doc.ArtifactId, DocumentId: p.doc.DocumentId, Command: name, ArgsJson: string(b), Yes: true, ThreadId: thread}))
	if err != nil {
		t.Fatalf("%s in %s: %v", name, thread, err)
	}
	defer func() { _ = stream.Close() }()
	if !stream.Receive() {
		t.Fatalf("%s in %s: %v", name, thread, stream.Err())
	}
	return stream.Msg().GetResult().GetConfirmation() != nil
}
