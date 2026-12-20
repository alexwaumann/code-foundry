package api

import (
	"fmt"
	"strings"
	"testing"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
)

// After an action, the window of either kind of page learns which message of the stream has what
// the action did.
func TestSettledPageHasTheMessage(t *testing.T) {
	p := newOperationPages(t)
	mounted, err := p.client.plugin.WatchFrontendResources(t.Context(), connect.NewRequest(&v1.WatchFrontendResourcesRequest{
		Instance: p.mounted.Instance, Version: p.mounted.Version, Binding: p.mounted.Binding, Session: "mounted"}))
	if err != nil {
		t.Fatal(err)
	}
	file, err := p.client.page.WatchArtifactResources(t.Context(), connect.NewRequest(&v1.WatchArtifactResourcesRequest{
		Path: p.file.Path, ArtifactId: p.file.ArtifactId, DocumentId: p.file.DocumentId, Session: "file"}))
	if err != nil {
		t.Fatal(err)
	}
	type message interface {
		GetValues() []*v1.PageWatchValue
		GetNumber() uint64
	}
	for session, receive := range map[string]func() message{
		"mounted": func() message { mounted.Receive(); return mounted.Msg() },
		"file":    func() message { file.Receive(); return file.Msg() },
	} {
		settle := func() uint64 {
			t.Helper()
			res, err := p.client.plugin.SettlePageWatches(t.Context(), connect.NewRequest(&v1.SettlePageWatchesRequest{Session: session}))
			if err != nil {
				t.Fatal(err)
			}
			return res.Msg.Number
		}
		receive()
		if got := settle(); got != 0 {
			t.Errorf("%s: a page that watches nothing waits for message %d", session, got)
		}
		if _, err := p.client.plugin.ChangePageWatches(t.Context(), connect.NewRequest(&v1.ChangePageWatchesRequest{Session: session,
			Start: []*v1.PageWatch{{Id: 1, Resource: "pr.dashboard", ArgsJson: "{}", Select: []string{"authored.items.title"}}}})); err != nil {
			t.Fatal(err)
		}
		// Until the first value is there, no action waits for it: it will have what the action did.
		number := receive().GetNumber()
		for n := range 20 {
			title := fmt.Sprint("Title ", n)
			p.gh.SetDashboard(gh.Dashboard{Authored: []gh.PullRequest{{Repo: "o/r", Number: 7, Title: title}}})
			want := settle()
			if want <= number {
				t.Fatalf("%s: message %d is to have %q, and the page had that one before", session, want, title)
			}
			said := ""
			for number < want {
				m := receive()
				if number++; m.GetNumber() != number {
					t.Fatalf("%s: a message has the number %d, want %d", session, m.GetNumber(), number)
				}
				said = fmt.Sprint(m.GetValues())
			}
			if !strings.Contains(said, title) {
				t.Fatalf("%s: message %d is %s, want %q in it", session, number, said, title)
			}
		}
		if got := settle(); got != number {
			t.Errorf("%s: message %d after nothing has changed, want %d", session, got, number)
		}
	}
	if _, err := p.client.plugin.SettlePageWatches(t.Context(), connect.NewRequest(&v1.SettlePageWatchesRequest{Session: "gone"})); connect.CodeOf(err) != connect.CodeNotFound {
		t.Errorf("a page that is over: %v", err)
	}
}

// A window that waits for a message gets it, though the page has ended the watch that it was for.
func TestPromisedMessageIsSent(t *testing.T) {
	p := newOperationPages(t)
	w, err := p.manager.WatchArtifactResources(t.Context(), "page")
	if err != nil {
		t.Fatal(err)
	}
	if err := p.manager.ChangePageWatches("page", []plugin.PageWatch{{ID: 1, Resource: "pr.dashboard", ArgsJSON: "{}"}}, nil); err != nil {
		t.Fatal(err)
	}
	<-w.Changed() // the first value is in the mailbox, and stays there
	number, err := p.manager.SettlePageWatches(t.Context(), "page", time.Time{}, "")
	if err != nil || number != 1 {
		t.Fatalf("message %d, %v", number, err)
	}
	if err := p.manager.ChangePageWatches("page", []plugin.PageWatch{{ID: 2, Resource: "nothing"}}, []uint64{1}); err != nil {
		t.Fatal(err)
	}
	if err := p.manager.ChangePageWatches("page", nil, []uint64{2}); err != nil {
		t.Fatal(err)
	}
	enough := fmt.Errorf("enough")
	var got []pageWatchMessage
	err = sendPageWatches(w, 0, func() error { return nil }, func(m pageWatchMessage) error {
		if got = append(got, m); m.number > 0 {
			return enough
		}
		return nil
	})
	if err != enough || len(got) != 2 || got[1].number != 1 || len(got[1].values) != 0 {
		t.Errorf("sent %+v, %v", got, err)
	}
}
