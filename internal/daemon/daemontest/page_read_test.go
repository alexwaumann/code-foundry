package daemontest

import (
	"strings"
	"testing"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/client"
)

// Only the window reads for a page, and reads ahead for one: an HTML page and a plugin's page
// alike, by the operation's name on Command.Invoke and on PrefetchResource. A read ahead of a
// name that the page may not read is refused as its read is.
func TestWhoReadsForAPage(t *testing.T) {
	d := Start(t, nil)
	w := &world{Daemon: d, t: t, ids: map[string]string{"Root": d.Root}}
	repo("app")(t, w)
	project := at(t, d.command(t, true, "project.add", map[string]any{"path": d.Root + "/app"}), "id")
	claude("text-table.jsonl")(t, w)
	worker := at(t, d.command(t, true, "thread.new", map[string]any{"project": project, "prompt": "Hello", "name": "Worker"}), "thread.id")
	p := openPage(t, d)
	d.Write(t, "app/notes.txt", "Tables and lists\n", 0o600)
	d.command(t, true, "plugin.enable", map[string]any{"plugin": "file-viewer"})
	stream, err := d.Client.Page.Open(t.Context(), openView(&v1.SurfaceRef{Plugin: "file-viewer", Surface: "file", Target: "file:" + d.Root + "/app/notes.txt"}))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = stream.Close() }()
	var shown *v1.SurfaceView
	for shown == nil && stream.Receive() {
		if v := stream.Msg().GetPlugin().GetView(); v.GetPreferencesId() != "" {
			shown = v
		}
	}
	if shown == nil {
		t.Fatalf("no view: %v", stream.Err())
	}
	pages := map[string]*v1.PageRef{
		"an HTML page":    {Page: &v1.PageRef_Html{Html: &v1.HtmlPageRef{Path: p.doc.Path, ArtifactId: p.doc.ArtifactId, DocumentId: p.doc.DocumentId}}},
		"a plugin's page": {Page: &v1.PageRef_Plugin{Plugin: &v1.PluginPageRef{Instance: shown.GetInstance(), Binding: shown.GetPreferencesId(), Version: shown.GetVersion()}}},
	}

	const notWindow = "only the app's window"
	const search = "not allowed for agent search's credential"
	for _, tc := range []struct {
		who   string
		as    func() *client.Client
		read  string // the words of the refusal of a read, "" for none
		ahead string // of a read ahead
	}{
		{"the window", func() *client.Client { return d.Client }, "", ""},
		{"the user's CLI", func() *client.Client { return client.New(d.Paths) }, notWindow, notWindow},
		{"a thread", func() *client.Client { return d.as(t, worker) }, notWindow, "a thread's credential does not open this procedure"},
		// Its credential ends with the search: a stand-in for Claude with nothing to say keeps
		// the row's search open.
		{"an agent search", func() *client.Client { claude()(t, w); agentSearch(t, w); return d.as(t, "search") }, search, search},
	} {
		t.Run(tc.who, func(t *testing.T) {
			as := tc.as()
			refused := func(call, words string, err error, code ...connect.Code) {
				t.Helper()
				switch {
				case words == "" && len(code) == 0 && err != nil:
					t.Errorf("%s: %v", call, err)
				case words == "" && len(code) > 0 && connect.CodeOf(err) != code[0]:
					t.Errorf("%s: %v, want %v", call, err, code[0])
				case words != "" && (connect.CodeOf(err) != connect.CodePermissionDenied || !strings.Contains(err.Error(), words)):
					t.Errorf("%s: %v, want PermissionDenied saying %q", call, err, words)
				}
			}
			for kind, ref := range pages {
				res, err := as.Command.Invoke(t.Context(), connect.NewRequest(&v1.InvokeCommandRequest{Name: "thread.list", Page: ref, ArgsJson: "{}"}))
				refused(kind+" reads", tc.read, err)
				if tc.read == "" && !strings.Contains(res.Msg.GetResultJson(), worker) {
					t.Errorf("%s reads %s", kind, res.Msg.GetResultJson())
				}
				if tc.read != "" {
					// A name that the caller may run without a page is still no page's read for it.
					_, err := as.Command.Invoke(t.Context(), connect.NewRequest(&v1.InvokeCommandRequest{Name: "thread.read", Page: ref, ArgsJson: `{"thread":"` + worker + `"}`}))
					refused(kind+" reads thread.read", notWindow, err)
				}
				_, err = as.Plugin.PrefetchResource(t.Context(), connect.NewRequest(&v1.PrefetchResourceRequest{Resource: "thread.list", ArgsJson: "{}", Page: ref}))
				refused(kind+" reads ahead", tc.ahead, err)
				// An action is no read: refused ahead as it is read, and the page hears nothing.
				_, err = as.Plugin.PrefetchResource(t.Context(), connect.NewRequest(&v1.PrefetchResourceRequest{Resource: "thread.archive", ArgsJson: "{}", Page: ref}))
				if tc.ahead == "" {
					_, read := as.Command.Invoke(t.Context(), connect.NewRequest(&v1.InvokeCommandRequest{Name: "thread.archive", Page: ref, ArgsJson: "{}"}))
					if err == nil || connect.CodeOf(err) != connect.CodeOf(read) || err.Error() != read.Error() {
						t.Errorf("%s reads thread.archive ahead: %v, and reads it: %v", kind, err, read)
					}
				} else {
					refused(kind+" reads an action ahead", tc.ahead, err)
				}
			}
		})
	}
}
