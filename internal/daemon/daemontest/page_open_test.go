package daemontest

import (
	"strings"
	"testing"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/client"
)

// Only the window opens an HTML page: its document, or a view of it held while it shows. A
// plugin's view is also the user's CLI's and a thread's to open (plugin check), and what they get
// from it names no page they may then act as: the page's binding and version are refused them by
// Store, Fetch and Backend.
func TestWhoOpensAPage(t *testing.T) {
	d := Start(t, nil)
	w := &world{Daemon: d, t: t, ids: map[string]string{"Root": d.Root}}
	repo("app")(t, w)
	project := at(t, d.command(t, true, "project.add", map[string]any{"path": d.Root + "/app"}), "id")
	claude("text-table.jsonl")(t, w)
	worker := at(t, d.command(t, true, "thread.new", map[string]any{"project": project, "prompt": "Hello", "name": "Worker"}), "thread.id")
	p := openPage(t, d)
	d.Write(t, "app/notes.txt", "Tables and lists\n", 0o600)
	d.command(t, true, "plugin.enable", map[string]any{"plugin": "file-viewer"})
	view := &v1.SurfaceRef{Plugin: "file-viewer", Surface: "file", Target: "file:" + d.Root + "/app/notes.txt"}

	const notWindow = "only the app's window"
	for _, tc := range []struct {
		who   string
		as    func() *client.Client
		html  string // the words of the refusal of an HTML page, "" for none
		view  string // of a plugin's view
		pages string // of Store, Fetch and Backend for the page of that view
	}{
		{"the window", func() *client.Client { return d.Client }, "", "", ""},
		{"the user's CLI", func() *client.Client { return client.New(d.Paths) }, notWindow, "", notWindow},
		{"a thread", func() *client.Client { return d.as(t, worker) }, notWindow, "", "a thread's credential does not open this procedure"},
		// Its credential ends with the search: a stand-in for Claude with nothing to say keeps
		// the row's search open.
		{"an agent search", func() *client.Client { claude()(t, w); agentSearch(t, w); return d.as(t, "search") },
			"not allowed for agent search's credential", "not allowed for agent search's credential", ""},
	} {
		t.Run(tc.who, func(t *testing.T) {
			as := tc.as()
			// The window may get another refusal, that of the call itself (code), but never this one.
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
			// first is the first message of what req opens, and the stream's error if none came.
			first := func(req *v1.OpenPageRequest) (*v1.OpenPageResponse, error) {
				stream, err := as.Page.Open(t.Context(), connect.NewRequest(req))
				if err != nil {
					return nil, err
				}
				defer func() { _ = stream.Close() }()
				if !stream.Receive() {
					return nil, stream.Err()
				}
				return stream.Msg(), nil
			}
			html := &v1.OpenHtmlPage{Path: p.doc.Path, ArtifactId: p.doc.ArtifactId, DocumentId: p.doc.DocumentId}
			got, err := first(&v1.OpenPageRequest{Page: &v1.OpenPageRequest_Html{Html: html}})
			refused("the page's document", tc.html, err)
			if tc.html == "" && !strings.Contains(string(got.GetHtml().GetArtifactHtml()), "A page") {
				t.Errorf("the page's document: %v", got)
			}
			html.ViewId = "by " + tc.who
			_, err = first(&v1.OpenPageRequest{Page: &v1.OpenPageRequest_Html{Html: html}})
			refused("a view of the page", tc.html, err)

			stream, err := as.Page.Open(t.Context(), openView(view))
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
			refused("a plugin's view", tc.view, stream.Err())
			if tc.view != "" {
				return
			}
			if shown == nil {
				t.Fatalf("no view: %v", stream.Err())
			}
			// The view's own page, as the window would mount it.
			ref := &v1.PageRef{Page: &v1.PageRef_Plugin{Plugin: &v1.PluginPageRef{Instance: shown.GetInstance(), Binding: shown.GetPreferencesId(), Version: shown.GetVersion()}}}
			_, err = as.Page.Store(t.Context(), connect.NewRequest(&v1.StorePageRequest{Page: ref}))
			refused("Page.Store", tc.pages, err)
			// The daemon fetches nothing on loopback, for anybody.
			_, err = as.Page.Fetch(t.Context(), connect.NewRequest(&v1.FetchPageRequest{Page: ref, Url: "http://127.0.0.1:1/"}))
			refused("Page.Fetch", tc.pages, err, connect.CodeInvalidArgument)
			// A call with no input at all.
			_, err = as.Page.Backend(t.Context(), connect.NewRequest(&v1.PageBackendRequest{Page: ref, Name: "any"}))
			refused("Page.Backend", tc.pages, err, connect.CodeInvalidArgument)
		})
	}
}
