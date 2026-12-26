package daemontest

import (
	"strings"
	"testing"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/client"
)

// Only the window shows pages, so only its credential may call for one: watch it, change the
// watches or wait for them, keep or read its storage, fetch for it, ask for its secrets, report
// its errors or call its backend. The user's CLI on the socket, a thread and an agent search are refused, whatever page
// or session they name.
func TestOnlyTheWindowCallsForAPage(t *testing.T) {
	d := Start(t, nil)
	w := &world{Daemon: d, t: t, ids: map[string]string{"Root": d.Root}}
	repo("app")(t, w)
	project := at(t, d.command(t, true, "project.add", map[string]any{"path": d.Root + "/app"}), "id")
	claude("text-table.jsonl")(t, w)
	worker := at(t, d.command(t, true, "thread.new", map[string]any{"project": project, "prompt": "Hello", "name": "Worker"}), "thread.id")
	p := openPage(t, d) // the window's, open on the session "page"
	ref := &v1.PageRef{Page: &v1.PageRef_Html{Html: &v1.HtmlPageRef{Path: p.doc.Path, ArtifactId: p.doc.ArtifactId, DocumentId: p.doc.DocumentId}}}
	for _, tc := range []struct {
		who   string
		as    func() *client.Client
		words string // of the refusal, "" for none
	}{
		{"the window", func() *client.Client { return d.Client }, ""},
		{"the user's CLI", func() *client.Client { return client.New(d.Paths) }, "only the app's window"},
		{"a thread", func() *client.Client { return d.as(t, worker) }, "a thread's credential does not open this procedure"},
		// Its credential ends with the search: a stand-in for Claude with nothing to say keeps
		// the row's search open.
		{"an agent search", func() *client.Client { claude()(t, w); agentSearch(t, w); return d.as(t, "search") }, "not allowed for agent search's credential"},
	} {
		t.Run(tc.who, func(t *testing.T) {
			as := tc.as()
			// The window may get another refusal, that of the call itself (code), but never this one.
			refused := func(call string, err error, code ...connect.Code) {
				t.Helper()
				switch {
				case tc.words == "" && len(code) == 0 && err != nil:
					t.Errorf("%s: %v", call, err)
				case tc.words == "" && len(code) > 0 && connect.CodeOf(err) != code[0]:
					t.Errorf("%s: %v, want %v", call, err, code[0])
				case tc.words != "" && (connect.CodeOf(err) != connect.CodePermissionDenied || !strings.Contains(err.Error(), tc.words)):
					t.Errorf("%s: %v, want PermissionDenied saying %q", call, err, tc.words)
				}
			}
			stream, err := as.Data.Watch(t.Context(), connect.NewRequest(&v1.WatchDataRequest{Page: ref, Session: "by " + tc.who}))
			if err == nil {
				if !stream.Receive() {
					err = stream.Err()
				}
				_ = stream.Close()
			}
			refused("Data.Watch", err)
			_, err = as.Data.Change(t.Context(), connect.NewRequest(&v1.ChangeDataRequest{Session: "page",
				Start: []*v1.PageWatch{{Id: 99, Resource: "thread.list", ArgsJson: "{}"}}}))
			refused("Data.Change", err)
			_, err = as.Data.Settle(t.Context(), connect.NewRequest(&v1.SettleDataRequest{Session: "page"}))
			refused("Data.Settle", err)
			_, err = as.Page.Store(t.Context(), connect.NewRequest(&v1.StorePageRequest{Page: ref}))
			refused("Page.Store", err)
			// The daemon fetches nothing on loopback, for anybody.
			_, err = as.Page.Fetch(t.Context(), connect.NewRequest(&v1.FetchPageRequest{Page: ref, Url: "http://127.0.0.1:1/"}))
			refused("Page.Fetch", err, connect.CodeInvalidArgument)
			// The host's native sheet asks with the window's token as well.
			_, err = as.Page.Credential(t.Context(), connect.NewRequest(&v1.PageCredentialRequest{Page: ref, Key: "token"}))
			refused("Page.Credential", err)
			// Only a plugin's page reports its errors and has a backend.
			_, err = as.Page.Report(t.Context(), connect.NewRequest(&v1.ReportPageRequest{Page: ref}))
			refused("Page.Report", err, connect.CodeInvalidArgument)
			_, err = as.Page.Backend(t.Context(), connect.NewRequest(&v1.PageBackendRequest{Page: ref, Name: "any"}))
			refused("Page.Backend", err, connect.CodeInvalidArgument)
		})
	}
}
