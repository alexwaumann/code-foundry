package daemontest

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/client"
)

// Attaching to a plugin's view by its instance key is checked as opening it is. The view of a
// File tab whose file pages may not read is the window's alone, though the user showed the file
// in that tab and its key is easy to work out: the user's CLI, a thread and an agent search are
// refused it, to watch it, for a shot of it, or to act on it.
func TestAttachingIsCheckedAsOpening(t *testing.T) {
	d := Start(t, nil)
	w := &world{Daemon: d, t: t, ids: map[string]string{"Root": d.Root}}
	repo("app")(t, w)
	project := at(t, d.command(t, true, "project.add", map[string]any{"path": d.Root + "/app"}), "id")
	claude("text-table.jsonl")(t, w)
	worker := at(t, d.command(t, true, "thread.new", map[string]any{"project": project, "prompt": "Hello", "name": "Worker"}), "thread.id")
	secret := filepath.Join(d.Root, ".npmrc")
	if err := os.WriteFile(secret, []byte("token=x\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	d.command(t, true, "plugin.enable", map[string]any{"plugin": "file-viewer"})
	d.command(t, true, "settings.set", map[string]any{"key": "plugins.file_view", "value": "plugin.file-viewer.file"})
	space := at(t, d.command(t, true, "layout.get", map[string]any{}), "currentSpaceId")
	added, err := d.Client.Layout.Apply(t.Context(), connect.NewRequest(&v1.ApplyLayoutRequest{Op: &v1.LayoutOp{Op: &v1.LayoutOp_AddTab{
		AddTab: &v1.AddTabOp{SpaceId: space, Tab: &v1.LayoutTab{Kind: "file", Params: map[string]string{"path": secret}}, Focus: true}}}}))
	if err != nil {
		t.Fatal(err)
	}
	tab := added.Msg.GetTabId()
	d.command(t, true, "file.show", map[string]any{"tab": tab, "path": secret})

	// The window's view of the tab, which stays on screen while the others try.
	ref := &v1.SurfaceRef{Plugin: "file-viewer", Surface: "file", Target: "file:" + secret, TabId: tab}
	shown, err := d.Client.Page.Open(t.Context(), openView(ref))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = shown.Close() }()
	var key string
	for key == "" && shown.Receive() {
		if st := shown.Msg().GetPlugin().GetState(); st != nil {
			key = st.GetInstance()
		}
	}
	if key == "" {
		t.Fatalf("the window's view has no instance: %v", shown.Err())
	}

	const notShown = "only when the user asks for it in its tab"
	for _, tc := range []struct {
		who   string
		as    func() *client.Client
		words string // of the refusal, "" for none
	}{
		{"the window", func() *client.Client { return d.Client }, ""},
		{"the user's CLI", func() *client.Client { return client.New(d.Paths) }, notShown},
		{"a thread", func() *client.Client { return d.as(t, worker) }, notShown},
		// Its credential ends with the search: a stand-in for Claude with nothing to say keeps
		// the row's search open.
		{"an agent search", func() *client.Client { claude()(t, w); agentSearch(t, w); return d.as(t, "search") }, "not allowed for agent search's credential"},
	} {
		t.Run(tc.who, func(t *testing.T) {
			as := tc.as()
			refused := func(call string, err error) {
				t.Helper()
				switch {
				case tc.words == "" && err != nil:
					t.Errorf("%s: %v", call, err)
				case tc.words != "" && (err == nil || !strings.Contains(err.Error(), tc.words)):
					t.Errorf("%s: %v, want a refusal saying %q", call, err, tc.words)
				}
			}
			stream, err := as.Page.Open(t.Context(), openView(&v1.SurfaceRef{Instance: key}))
			if err == nil {
				if !stream.Receive() {
					err = stream.Err()
				}
				_ = stream.Close()
			}
			refused("Page.Open", err)
			// No app is open to draw it: the window's shot gets past the check and fails there.
			_, err = as.Plugin.ShotSurface(t.Context(), connect.NewRequest(&v1.ShotSurfaceRequest{Instance: key}))
			if tc.words == "" && err != nil && strings.Contains(err.Error(), notShown) {
				t.Errorf("Plugin.ShotSurface: %v", err)
			} else if tc.words != "" {
				refused("Plugin.ShotSurface", err)
			}
			// An action on it by its key is the window's alone (plugin.act --instance), and its
			// plugin has no backend: the window gets past the check to that.
			_, err = invoke(t, as, &v1.InvokeCommandRequest{Name: "plugin.act", Context: &v1.UiContext{ActiveView: "plugin"}},
				map[string]any{"plugin": "file-viewer", "view": "file", "action": "any", "instance": key})
			if tc.words == "" && (err == nil || !strings.Contains(err.Error(), "a plugin without a backend has no actions")) || tc.words != "" && err == nil {
				t.Errorf("plugin.act --instance: %v", err)
			}
		})
	}
}

// openView is the request that opens a plugin's view.
func openView(ref *v1.SurfaceRef) *connect.Request[v1.OpenPageRequest] {
	return connect.NewRequest(&v1.OpenPageRequest{Page: &v1.OpenPageRequest_Plugin{Plugin: ref}})
}
