package daemontest

import (
	"strings"
	"testing"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/client"
)

// Only the window shows pages, so only its credential may watch one, change the watches or wait
// for them: the user's CLI on the socket, a thread and an agent search are refused, whatever
// page or session they name.
func TestOnlyTheWindowWatchesAPage(t *testing.T) {
	d := Start(t, nil)
	w := &world{Daemon: d, t: t, ids: map[string]string{"Root": d.Root}}
	repo("app")(t, w)
	project := at(t, d.command(t, true, "project.add", map[string]any{"path": d.Root + "/app"}), "id")
	claude("text-table.jsonl")(t, w)
	worker := at(t, d.command(t, true, "thread.new", map[string]any{"project": project, "prompt": "Hello", "name": "Worker"}), "thread.id")
	agentSearch(t, w)
	p := openPage(t, d) // the window's, open on the session "page"
	ref := &v1.PageRef{Page: &v1.PageRef_Html{Html: &v1.HtmlPageRef{Path: p.doc.Path, ArtifactId: p.doc.ArtifactId, DocumentId: p.doc.DocumentId}}}
	for _, tc := range []struct {
		who   string
		as    *client.Client
		words string // of the refusal, "" for none
	}{
		{"the window", d.Client, ""},
		{"the user's CLI", client.New(d.Paths), "only the app's window"},
		{"a thread", d.as(t, worker), "a thread's credential does not open this procedure"},
		{"an agent search", d.as(t, "search"), "not allowed for agent search's credential"},
	} {
		t.Run(tc.who, func(t *testing.T) {
			refused := func(call string, err error) {
				t.Helper()
				switch {
				case tc.words == "" && err != nil:
					t.Errorf("%s: %v", call, err)
				case tc.words != "" && (connect.CodeOf(err) != connect.CodePermissionDenied || !strings.Contains(err.Error(), tc.words)):
					t.Errorf("%s: %v, want PermissionDenied saying %q", call, err, tc.words)
				}
			}
			stream, err := tc.as.Data.Watch(t.Context(), connect.NewRequest(&v1.WatchDataRequest{Page: ref, Session: "by " + tc.who}))
			if err == nil {
				if !stream.Receive() {
					err = stream.Err()
				}
				_ = stream.Close()
			}
			refused("Data.Watch", err)
			_, err = tc.as.Data.Change(t.Context(), connect.NewRequest(&v1.ChangeDataRequest{Session: "page",
				Start: []*v1.PageWatch{{Id: 99, Resource: "thread.list", ArgsJson: "{}"}}}))
			refused("Data.Change", err)
			_, err = tc.as.Data.Settle(t.Context(), connect.NewRequest(&v1.SettleDataRequest{Session: "page"}))
			refused("Data.Settle", err)
		})
	}
}
